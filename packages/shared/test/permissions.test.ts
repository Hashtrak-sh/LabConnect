import { describe, expect, it } from 'vitest';

import {
  grantsFor,
  hasPermission,
  hasUnconditionalPermission,
  isPermissionCode,
  isRoleCode,
  PERMISSION_CODES,
  PERMISSION_CONDITIONS,
  PERMISSION_MATRIX,
  permissionsOf,
  ROLE_CODES,
  ROLES,
} from '../src/permissions.js';

describe('roles', () => {
  it('have unique abbreviations', () => {
    const abbreviations = ROLE_CODES.map((code) => ROLES[code].abbreviation);
    expect(new Set(abbreviations).size).toBe(ROLE_CODES.length);
  });

  it('isRoleCode accepts only role codes', () => {
    expect(isRoleCode('LAB_USER')).toBe(true);
    expect(isRoleCode('lab_user')).toBe(false);
    expect(isRoleCode(undefined)).toBe(false);
  });
});

describe('permission matrix', () => {
  it('uses every named condition at least once', () => {
    const used = new Set(
      PERMISSION_CODES.flatMap((code) =>
        Object.values(PERMISSION_MATRIX[code]).flatMap((grant) =>
          grant.access === 'CONDITIONAL' ? [grant.condition] : [],
        ),
      ),
    );
    expect([...used].sort()).toEqual(Object.keys(PERMISSION_CONDITIONS).sort());
  });

  it('gives the lab user the whole lab side', () => {
    for (const code of [
      'booking.decide',
      'intake.record',
      'report.submit',
      'report.release',
    ] as const) {
      expect(hasUnconditionalPermission(['LAB_USER'], code), code).toBe(true);
    }
    expect(hasPermission(['LAB_USER'], 'intake.consent')).toBe(false);
  });

  it('never lets Ops accept an intake or release a report (RR-7)', () => {
    expect(hasPermission(['PLATFORM_OPS'], 'intake.record')).toBe(false);
    expect(hasPermission(['PLATFORM_OPS'], 'report.release')).toBe(false);
  });
});

describe('hasPermission and grantsFor', () => {
  it('is false for no roles', () => {
    expect(hasPermission([], 'lab.search')).toBe(false);
    expect(grantsFor([], 'lab.search')).toEqual([]);
  });

  it('is true for any grant, and keeps the qualifier of each grant', () => {
    expect(hasPermission(['CUSTOMER_REQUESTER'], 'booking.pay')).toBe(false);
    expect(hasPermission(['LAB_USER'], 'booking.cancel')).toBe(true);
    expect(hasUnconditionalPermission(['LAB_USER'], 'booking.cancel')).toBe(false);
    expect(grantsFor(['LAB_USER'], 'booking.cancel')).toEqual([
      {
        role: 'LAB_USER',
        grant: { access: 'CONDITIONAL', condition: 'LAB_AFTER_PAYMENT' },
      },
    ]);
    expect(grantsFor(['CUSTOMER_REQUESTER'], 'report.download')).toEqual([
      { role: 'CUSTOMER_REQUESTER', grant: { access: 'OWN' } },
    ]);
  });

  it('combines several customer roles (RR-1)', () => {
    const roles = ['CUSTOMER_REQUESTER', 'CUSTOMER_FINANCE'] as const;
    expect(hasUnconditionalPermission(roles, 'booking.pay')).toBe(true);
    expect(grantsFor(roles, 'booking.pay').map((g) => g.role)).toEqual(['CUSTOMER_FINANCE']);
    expect(hasPermission(roles, 'dispute.decide')).toBe(false);
  });

  it('permissionsOf lists what a role holds', () => {
    expect(permissionsOf('PLATFORM_DATA_STEWARD')).toEqual([
      'lab.search',
      'masterdata.manage',
      'audit_log.view',
    ]);
    expect(permissionsOf('LAB_USER')).toContain('report.submit');
  });

  it('isPermissionCode accepts only permission codes', () => {
    expect(isPermissionCode('booking.decide')).toBe(true);
    expect(isPermissionCode('booking.approve')).toBe(false);
    expect(isPermissionCode('toString')).toBe(false);
    expect(isPermissionCode(42)).toBe(false);
  });
});
