BEGIN;
SET LOCAL lock_timeout = '5s';

-- Az értesítés a foglalással azonos tranzakcióban jön létre. Korábbi foglalásokról
-- nem készül visszamenőleg értesítés. A címzettek külön láttamozhatnak és halaszthatnak.
CREATE TABLE IF NOT EXISTS public.staff_appointment_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  -- A lemondásnak a foglalás fizikai törlése után is meg kell maradnia.
  appointment_id uuid NOT NULL,
  patient_id uuid REFERENCES public.patients(id) ON DELETE SET NULL,
  event_type text NOT NULL CHECK (event_type IN ('booked', 'changed', 'cancelled')),
  start_time timestamptz NOT NULL,
  previous_start_time timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  seen_at timestamptz,
  remind_at timestamptz
);

CREATE INDEX IF NOT EXISTS staff_appointment_notifications_feed
  ON public.staff_appointment_notifications (user_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS staff_appointment_notifications_pending
  ON public.staff_appointment_notifications (user_id, remind_at, created_at DESC)
  WHERE seen_at IS NULL OR remind_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS staff_appointment_notifications_patient
  ON public.staff_appointment_notifications (patient_id);

-- A naptár foglalásait mind a négy aktív munkatársi szerep látja.
-- A beteg nevét és elérhetőségét nem másoljuk át a címzettekhez.
CREATE OR REPLACE FUNCTION public.notify_staff_appointment(
  booking_id uuid, person_id uuid, action_name text, starts timestamptz, previous_start timestamptz
) RETURNS void LANGUAGE sql SET search_path = pg_catalog AS $$
  INSERT INTO public.staff_appointment_notifications
    (user_id, appointment_id, patient_id, event_type, start_time, previous_start_time, created_at)
  SELECT u.id, booking_id, (SELECT id FROM public.patients WHERE id = person_id FOR KEY SHARE),
         action_name, starts, NULLIF(previous_start, starts), statement_timestamp()
    FROM public.users u
   WHERE u.active AND u.role IN ('admin', 'fogpótlástanász', 'beutalo_orvos', 'technikus')
     -- A rendelés napján a már megkezdett időpont változása is fontos.
     AND greatest(starts, previous_start) >= date_trunc('day', now(), 'Europe/Budapest')
   -- A párhuzamos fióktörlés ne hagyjon érvénytelen címzettet az INSERT számára.
   ORDER BY u.id FOR KEY SHARE OF u;
$$;

CREATE OR REPLACE FUNCTION public.capture_staff_appointment_change()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  was_booked boolean := false;
  is_booked boolean := false;
  old_start timestamptz;
  new_start timestamptz;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    was_booked := OLD.appointment_status IS NULL
      AND (OLD.approval_status IS NULL OR OLD.approval_status = 'approved');
  END IF;
  IF TG_OP <> 'DELETE' THEN
    is_booked := NEW.appointment_status IS NULL
      AND (NEW.approval_status IS NULL OR NEW.approval_status = 'approved');
  END IF;

  -- Az ajánlat csak elfogadáskor foglalás. A portál az alapértelmezett
  -- created_via='migration' értéket is használja, ezért ez nem kizáró ok.
  IF NOT was_booked AND is_booked THEN
    IF TG_OP = 'INSERT' AND NEW.created_via = 'google_import' THEN RETURN NULL; END IF;
    SELECT start_time INTO new_start FROM public.available_time_slots WHERE id = NEW.time_slot_id;
    IF new_start IS NOT NULL THEN
      PERFORM public.notify_staff_appointment(NEW.id, NEW.patient_id, 'booked', new_start, NULL);
    END IF;
  ELSIF was_booked AND NOT is_booked THEN
    IF TG_OP = 'DELETE' OR NEW.appointment_status IN ('cancelled_by_doctor', 'cancelled_by_patient')
                        OR NEW.approval_status = 'rejected' THEN
      SELECT start_time INTO old_start FROM public.available_time_slots WHERE id = OLD.time_slot_id;
      -- A sáv kaszkádolt törlését már a sáv törlése előtt rögzítettük.
      IF old_start IS NOT NULL THEN
        PERFORM public.notify_staff_appointment(OLD.id, OLD.patient_id, 'cancelled', old_start, NULL);
      END IF;
    END IF;
  ELSIF was_booked AND is_booked AND
      (OLD.time_slot_id, OLD.patient_id, OLD.dentist_email, OLD.duration_minutes, OLD.appointment_type, OLD.type_label)
      IS DISTINCT FROM
      (NEW.time_slot_id, NEW.patient_id, NEW.dentist_email, NEW.duration_minutes, NEW.appointment_type, NEW.type_label)
  THEN
    SELECT start_time INTO old_start FROM public.available_time_slots WHERE id = OLD.time_slot_id;
    SELECT start_time INTO new_start FROM public.available_time_slots WHERE id = NEW.time_slot_id;
    IF new_start IS NOT NULL THEN
      PERFORM public.notify_staff_appointment(NEW.id, NEW.patient_id, 'changed', new_start, old_start);
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS staff_appointment_change ON public.appointments;
CREATE TRIGGER staff_appointment_change
  AFTER INSERT OR DELETE OR UPDATE OF time_slot_id, patient_id, dentist_email, duration_minutes,
    appointment_type, type_label, appointment_status, approval_status ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION public.capture_staff_appointment_change();

-- A naptár a sáv kezdetét mutatja. Helyben történő szerkesztésnél maga a
-- foglalás sora nem feltétlenül módosul.
CREATE OR REPLACE FUNCTION public.capture_staff_booked_slot_change()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  booking record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (OLD.start_time, OLD.user_id, OLD.duration_minutes, OLD.cim, OLD.teremszam)
       IS NOT DISTINCT FROM
       (NEW.start_time, NEW.user_id, NEW.duration_minutes, NEW.cim, NEW.teremszam)
       -- A foglalási tranzakció végén a helyszín beállítása még a foglalás része.
       OR (OLD.status = 'available' AND NEW.status = 'booked' AND OLD.start_time = NEW.start_time)
    THEN RETURN NEW; END IF;
  END IF;

  SELECT id, patient_id INTO booking FROM public.appointments
    WHERE time_slot_id = OLD.id AND appointment_status IS NULL
      AND (approval_status IS NULL OR approval_status = 'approved');
  IF FOUND THEN
    IF TG_OP = 'DELETE' THEN
      PERFORM public.notify_staff_appointment(booking.id, booking.patient_id, 'cancelled', OLD.start_time, NULL);
    ELSE
      PERFORM public.notify_staff_appointment(booking.id, booking.patient_id, 'changed', NEW.start_time, OLD.start_time);
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS staff_booked_slot_change ON public.available_time_slots;
CREATE TRIGGER staff_booked_slot_change
  AFTER UPDATE OF start_time, user_id, duration_minutes, cim, teremszam ON public.available_time_slots
  FOR EACH ROW EXECUTE FUNCTION public.capture_staff_booked_slot_change();

DROP TRIGGER IF EXISTS staff_booked_slot_delete ON public.available_time_slots;
CREATE TRIGGER staff_booked_slot_delete
  BEFORE DELETE ON public.available_time_slots
  FOR EACH ROW EXECUTE FUNCTION public.capture_staff_booked_slot_change();

COMMIT;
