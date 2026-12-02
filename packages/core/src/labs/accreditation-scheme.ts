import { Prisma } from '@labconnect/database';

/**
 * The accreditation scheme is NABL only: one body, and one standard per lab category (CD-03:
 * medical labs are not supported). So both are constants, and an accreditation says its category.
 */
const BODY = {
  code: 'NABL',
  name: 'National Accreditation Board for Testing and Calibration Laboratories',
};

/** The body and standard columns of `accreditation a`, as the reads that show them expect. */
export const accreditationSchemeColumns = Prisma.sql`
  ${BODY.code}::text AS body_code, ${BODY.name}::text AS body_name,
  NULL::text AS verification_url_template,
  CASE a.lab_category WHEN 'TESTING' THEN 'ISO_IEC_17025_TESTING'
                      WHEN 'CALIBRATION' THEN 'ISO_IEC_17025_CALIBRATION'
                      ELSE 'ISO_15189' END AS standard_code,
  CASE a.lab_category WHEN 'TESTING' THEN 'ISO/IEC 17025 (testing)'
                      WHEN 'CALIBRATION' THEN 'ISO/IEC 17025 (calibration)'
                      ELSE 'ISO 15189 (medical)' END AS standard_name`;
