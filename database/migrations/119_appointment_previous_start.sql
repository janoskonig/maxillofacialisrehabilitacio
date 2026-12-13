BEGIN;
SET LOCAL lock_timeout = '5s';

-- Csak az utolsó ténylegesen lefoglalt kezdés. Az új azonosítóval létrehozott
-- csere esetén a foglaló tranzakció adja át a felszabadított sáv idejét.
-- A régi, egymástól független foglalásokat nem párosítjuk visszamenőleg.
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS previous_start_time timestamptz;

CREATE OR REPLACE FUNCTION public.remember_appointment_start()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  old_start timestamptz;
  new_start timestamptz;
BEGIN
  IF OLD.appointment_status IN ('cancelled_by_doctor', 'cancelled_by_patient')
     AND NEW.appointment_status IS NULL THEN
    -- A lemondott sáv UPSERT-je új foglalás. A korábbi páciens idejét soha
    -- ne vigyük át. Az alkalmazás a csere időpontját külön átadja, ha ismert.
    IF NEW.previous_start_time IS NOT DISTINCT FROM OLD.previous_start_time THEN
      NEW.previous_start_time := NULL;
    END IF;
  ELSIF OLD.patient_id IS DISTINCT FROM NEW.patient_id THEN
    NEW.previous_start_time := NULL;
  ELSIF OLD.time_slot_id IS DISTINCT FROM NEW.time_slot_id
      AND OLD.appointment_status IS NULL AND NEW.appointment_status IS NULL
      AND (OLD.approval_status IS NULL OR OLD.approval_status = 'approved') THEN
    -- Az elutasított ajánlat alternatívája nem újabb átfoglalás.
    SELECT start_time INTO old_start FROM public.available_time_slots WHERE id = OLD.time_slot_id;
    SELECT start_time INTO new_start FROM public.available_time_slots WHERE id = NEW.time_slot_id;
    IF old_start <> new_start THEN
      NEW.previous_start_time := old_start;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS remember_appointment_start ON public.appointments;
CREATE TRIGGER remember_appointment_start
  BEFORE UPDATE OF time_slot_id, patient_id, appointment_status ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION public.remember_appointment_start();

-- A naptárból magát a sávot is át lehet időzíteni. A külön mező frissítése
-- nem váltja ki újra a foglalásváltozásról szóló értesítést.
CREATE OR REPLACE FUNCTION public.remember_booked_slot_start()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  UPDATE public.appointments SET previous_start_time = OLD.start_time
    WHERE time_slot_id = NEW.id AND appointment_status IS NULL
      AND (approval_status IS NULL OR approval_status = 'approved');
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS remember_booked_slot_start ON public.available_time_slots;
CREATE TRIGGER remember_booked_slot_start
  AFTER UPDATE OF start_time ON public.available_time_slots
  FOR EACH ROW WHEN (OLD.start_time IS DISTINCT FROM NEW.start_time)
  EXECUTE FUNCTION public.remember_booked_slot_start();

COMMIT;
