/**
 * Canonical SELECT field lists for the patients table and patients_full view.
 *
 * PATIENT_SELECT_FIELDS — full patient row from the patients_full VIEW (core + all child-table columns).
 * PATIENT_LIST_FIELDS  — narrow projection from core patients table (~12 cols) for list views.
 *
 * All column aliases match the camelCase property names used by the front-end
 * (i.e. the Patient type in lib/types.ts).
 */

/** Full patient row — queries patients_full VIEW (all child tables joined). */
export const PATIENT_SELECT_FIELDS = `
  id,
  nev,
  taj,
  telefonszam,
  szuletesi_datum::text as "szuletesiDatum",
  nem,
  email,
  cim,
  varos,
  iranyitoszam,
  torvenyes_kepviselo_nev as "torvenyesKepviseloNev",
  torvenyes_kepviselo_kapcsolat as "torvenyesKepviseloKapcsolat",
  torvenyes_kepviselo_email as "torvenyesKepviseloEmail",
  beutalo_orvos as "beutaloOrvos",
  beutalo_intezmeny as "beutaloIntezmeny",
  beutalo_indokolas as "beutaloIndokolas",
  primer_mutet_leirasa as "primerMutetLeirasa",
  mutet_ideje::text as "mutetIdeje",
  szovettani_diagnozis as "szovettaniDiagnozis",
  nyaki_blokkdisszekcio as "nyakiBlokkdisszekcio",
  alkoholfogyasztas,
  dohanyzas_szam as "dohanyzasSzam",
  kezelesre_erkezes_indoka as "kezelesreErkezesIndoka",
  maxilladefektus_van as "maxilladefektusVan",
  brown_fuggoleges_osztaly as "brownFuggolegesOsztaly",
  brown_vizszintes_komponens as "brownVizszintesKomponens",
  mandibuladefektus_van as "mandibuladefektusVan",
  kovacs_dobak_osztaly as "kovacsDobakOsztaly",
  maxilla_defektus_raszter as "maxillaDefektusRaszter",
  mandibula_defektus_raszter as "mandibulaDefektusRaszter",
  nyelvmozgasok_akadalyozottak as "nyelvmozgásokAkadályozottak",
  gombocos_beszed as "gombocosBeszed",
  nyalmirigy_allapot as "nyalmirigyAllapot",
  fabian_fejerdy_protetikai_osztaly_felso as "fabianFejerdyProtetikaiOsztalyFelso",
  fabian_fejerdy_protetikai_osztaly_also as "fabianFejerdyProtetikaiOsztalyAlso",
  radioterapia,
  radioterapia_dozis as "radioterapiaDozis",
  radioterapia_datum_intervallum as "radioterapiaDatumIntervallum",
  chemoterapia,
  chemoterapia_leiras as "chemoterapiaLeiras",
  fabian_fejerdy_protetikai_osztaly as "fabianFejerdyProtetikaiOsztaly",
  kezeleoorvos,
  kezeleoorvos_intezete as "kezeleoorvosIntezete",
  felvetel_datuma as "felvetelDatuma",
  felso_fogpotlas_van as "felsoFogpotlasVan",
  felso_fogpotlas_mikor as "felsoFogpotlasMikor",
  felso_fogpotlas_keszito as "felsoFogpotlasKeszito",
  felso_fogpotlas_elegedett as "felsoFogpotlasElegedett",
  felso_fogpotlas_problema as "felsoFogpotlasProblema",
  also_fogpotlas_van as "alsoFogpotlasVan",
  also_fogpotlas_mikor as "alsoFogpotlasMikor",
  also_fogpotlas_keszito as "alsoFogpotlasKeszito",
  also_fogpotlas_elegedett as "alsoFogpotlasElegedett",
  also_fogpotlas_problema as "alsoFogpotlasProblema",
  meglevo_fogak as "meglevoFogak",
  felso_fogpotlas_tipus as "felsoFogpotlasTipus",
  to_jsonb(patients_full)->'felso_fogpotlas_tipusok' as "felsoFogpotlasTipusok",
  to_jsonb(patients_full)->'also_fogpotlas_tipusok' as "alsoFogpotlasTipusok",
  also_fogpotlas_tipus as "alsoFogpotlasTipus",
  meglevo_implantatumok as "meglevoImplantatumok",
  nem_ismert_poziciokban_implantatum as "nemIsmertPoziciokbanImplantatum",
  nem_ismert_poziciokban_implantatum_reszletek as "nemIsmertPoziciokbanImplantatumRészletek",
  tnm_staging as "tnmStaging",
  bno,
  diagnozis,
  baleset_idopont::text as "balesetIdopont",
  baleset_etiologiaja as "balesetEtiologiaja",
  baleset_egyeb as "balesetEgyeb",
  veleszuletett_rendellenessegek as "veleszuletettRendellenessegek",
  veleszuletett_mutetek_leirasa as "veleszuletettMutetekLeirasa",
  kezelesi_terv_felso as "kezelesiTervFelso",
  kezelesi_terv_also as "kezelesiTervAlso",
  kezelesi_terv_arcot_erinto as "kezelesiTervArcotErinto",
  kortorteneti_osszefoglalo as "kortortenetiOsszefoglalo",
  kezelesi_terv_melleklet as "kezelesiTervMelleklet",
  szakorvosi_velemeny as "szakorvosiVelemény",
  halal_datum::text as "halalDatum",
  created_at as "createdAt",
  updated_at as "updatedAt",
  created_by as "createdBy",
  updated_by as "updatedBy"
`;

/** The source table/view for full-row patient queries. */
export const PATIENTS_FULL_TABLE = 'patients_full';

/**
 * Narrow projection from the core patients table only (~12 cols).
 * Used for patient list endpoints where enrichment provides the rest.
 */
export const PATIENT_LIST_FIELDS = `
  id,
  nev,
  taj,
  telefonszam,
  szuletesi_datum::text as "szuletesiDatum",
  nem,
  email,
  cim,
  varos,
  iranyitoszam,
  kezeleoorvos,
  kezeleoorvos_intezete as "kezeleoorvosIntezete",
  felvetel_datuma as "felvetelDatuma",
  halal_datum::text as "halalDatum",
  intake_status as "intakeStatus",
  created_at as "createdAt",
  updated_at as "updatedAt",
  created_by as "createdBy",
  updated_by as "updatedBy"
`;
