import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { config as appConfig } from '../config/config.js';
import app from '../server.js';
import User, {
  normalizeRole,
  isEmailDomainAllowed,
  isBootstrapAdminEmail,
} from '../models/User.js';
import Device from '../models/Device.js';
import ConfigurationHistory from '../models/ConfigurationHistory.js';
import ConfigurationBackup from '../models/ConfigurationBackup.js';
import RefreshSession from '../models/RefreshSession.js';
import AuditLog from '../models/AuditLog.js';
import defaultSshService from '../services/sshService.js';
import {
  verifyBearerToken,
  generateToken,
  clearUserAuthCache,
} from '../middleware/auth.js';
import {
  issueOneTimeExchangeCode,
  _clearExchangeCodes,
} from '../routes/auth.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const USERS = {
  viewer: {
    id: '10000000-0000-4000-8000-000000000001',
    workspaceId: 'default',
    googleId: 'g-viewer',
    email: 'viewer@corp.example',
    name: 'Viewer User',
    role: 'viewer',
    isActive: true,
    preferences: { theme: 'system', language: 'en', notifications: true },
  },
  operator: {
    id: '10000000-0000-4000-8000-000000000002',
    workspaceId: 'default',
    googleId: 'g-operator',
    email: 'operator@corp.example',
    name: 'Operator User',
    role: 'operator',
    isActive: true,
    preferences: { theme: 'system', language: 'en', notifications: true },
  },
  approver: {
    id: '10000000-0000-4000-8000-000000000003',
    workspaceId: 'default',
    googleId: 'g-approver',
    email: 'approver@corp.example',
    name: 'Approver User',
    role: 'approver',
    isActive: true,
    preferences: { theme: 'system', language: 'en', notifications: true },
  },
  admin: {
    id: '10000000-0000-4000-8000-000000000004',
    workspaceId: 'default',
    googleId: 'g-admin',
    email: 'admin@corp.example',
    name: 'Admin User',
    role: 'admin',
    isActive: true,
    preferences: { theme: 'system', language: 'en', notifications: true },
  },
};

const DEVICE_ID = '20000000-0000-4000-8000-000000000001';
const CONFIG_ID = '30000000-0000-4000-8000-000000000001';
const BACKUP_ID = '40000000-0000-4000-8000-000000000001';

function extractCookieValue(setCookieHeaders, cookieName) {
  const list = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders].filter(Boolean);
  for (const header of list) {
    const match = header.match(new RegExp(`^${cookieName}=([^;]+)`));
    if (match) return match[1];
  }
  return null;
}

function mockAuthUserLookup() {
  const byId = new Map(Object.values(USERS).map((u) => [u.id, u]));
  return jest.spyOn(User, 'findById').mockImplementation(async (id) => byId.get(id) || null);
}

describe('Milestone 1 — SQL Migration, Schema & Stateless Hygiene', () => {
  test('migration_production_m1.sql and schema.sql define team workspace, RBAC, SET NULL FKs, refresh_sessions, approvals, and immutable audit_logs', () => {
    const supabaseDir = path.resolve(__dirname, '../supabase');
    const migrationSql = fs.readFileSync(
      path.join(supabaseDir, 'migration_production_m1.sql'),
      'utf8'
    );
    const schemaSql = fs.readFileSync(path.join(supabaseDir, 'schema.sql'), 'utf8');

    for (const sql of [migrationSql, schemaSql]) {
      expect(sql).toContain("'viewer', 'operator', 'approver', 'admin'");
      expect(sql).toContain('workspace_id');
      expect(sql).toContain('ON DELETE SET NULL');
      expect(sql).toContain('uq_devices_workspace_ip');
      expect(sql).toContain('uq_devices_workspace_name');
      expect(sql).toContain('public.refresh_sessions');
      expect(sql).toContain('approval_status');
      expect(sql).toContain('trg_audit_logs_immutable');
      expect(sql).toContain('prevent_audit_log_mutation');
    }

    // Ensure team tables use ON DELETE SET NULL (not CASCADE) for user_id so deleting a user preserves team inventory
    for (const table of ['devices', 'configuration_backups', 'configuration_histories']) {
      const tableMatch = schemaSql.match(
        new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table}\\s*\\([\\s\\S]*?\\);`)
      );
      expect(tableMatch).toBeTruthy();
      expect(tableMatch[0]).toMatch(/user_id\s+UUID\s+REFERENCES\s+public\.users\(id\)\s+ON DELETE SET NULL/);
      expect(tableMatch[0]).not.toMatch(/user_id\s+UUID[^,]*ON DELETE CASCADE/);
    }
  });

  test('server uses cookie-parser (no express-session) and preserves SSH hostVerifier exclusion', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8')
    );
    const serverSrc = fs.readFileSync(path.resolve(__dirname, '../server.js'), 'utf8');
    const sshSrc = fs.readFileSync(
      path.resolve(__dirname, '../services/sshService.js'),
      'utf8'
    );

    expect(pkg.dependencies['cookie-parser']).toBeDefined();
    expect(pkg.dependencies['express-session']).toBeUndefined();
    expect(serverSrc).toContain('cookieParser');
    expect(serverSrc).not.toMatch(/from\s+['"]express-session['"]/);
    expect(serverSrc).not.toContain('passport.session(');
    // Explicitly excluded by user request
    expect(sshSrc).toContain('hostVerifier: () => true');
  });
});

describe('Milestone 1 — JWT Hardening, Domain Allowlist & Role Normalization', () => {
  test('verifyBearerToken enforces HS256 and rejects alg:none or non-access tokens', async () => {
    const validToken = generateToken(USERS.operator);
    const verified = await verifyBearerToken(validToken);
    expect(verified.source).toBe('app');
    expect(verified.decoded.userId).toBe(USERS.operator.id);
    expect(verified.decoded.role).toBe('operator');

    // Unsigned alg:none token must be rejected
    const fakeHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const fakePayload = Buffer.from(
      JSON.stringify({ userId: USERS.admin.id, role: 'admin', type: 'access' })
    ).toString('base64url');
    await expect(verifyBearerToken(`${fakeHeader}.${fakePayload}.`)).rejects.toThrow();

    // Token with wrong type ('refresh') must be rejected as Bearer access token
    const refreshLike = jwt.sign(
      { userId: USERS.admin.id, type: 'refresh' },
      appConfig.auth.jwtSecret,
      { algorithm: 'HS256', expiresIn: '1h' }
    );
    await expect(verifyBearerToken(refreshLike)).rejects.toThrow();
  });

  test('normalizeRole, isEmailDomainAllowed, and isBootstrapAdminEmail enforce policy accurately', () => {
    expect(normalizeRole('user')).toBe('operator');
    expect(normalizeRole('admin')).toBe('admin');
    expect(normalizeRole('approver')).toBe('approver');
    expect(normalizeRole('unknown-role')).toBe('viewer');

    expect(isEmailDomainAllowed('alice@corp.example', ['corp.example'])).toBe(true);
    expect(isEmailDomainAllowed('alice@gmail.com', ['corp.example'])).toBe(false);
    expect(isEmailDomainAllowed('anyone@gmail.com', [])).toBe(true);

    expect(isBootstrapAdminEmail('Lead@Corp.Example', ['lead@corp.example'])).toBe(true);
    expect(isBootstrapAdminEmail('other@corp.example', ['lead@corp.example'])).toBe(false);
  });
});

describe('Milestone 1 — One-Time Exchange Code & HttpOnly Refresh Cookie Rotation', () => {
  beforeEach(() => {
    clearUserAuthCache();
    _clearExchangeCodes();
    RefreshSession._clearMemoryStore();
    jest.spyOn(AuditLog, 'record').mockResolvedValue(null);
    mockAuthUserLookup();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    clearUserAuthCache();
    _clearExchangeCodes();
    RefreshSession._clearMemoryStore();
  });

  test('POST /api/auth/exchange consumes 30s code once, sets HttpOnly cookie, and rejects replay/expiry', async () => {
    const code = issueOneTimeExchangeCode(USERS.operator.id);

    const firstRes = await request(app)
      .post('/api/auth/exchange')
      .send({ code });

    expect(firstRes.status).toBe(200);
    expect(firstRes.body.success).toBe(true);
    expect(typeof firstRes.body.token).toBe('string');
    expect(firstRes.body.refreshToken).toBeUndefined();
    expect(firstRes.body.user.email).toBe(USERS.operator.email);
    expect(firstRes.body.user.role).toBe('operator');

    const setCookies = firstRes.headers['set-cookie'] || [];
    const rtHeader = setCookies.find((c) => c.startsWith(`${appConfig.auth.refreshCookieName}=`));
    expect(rtHeader).toBeDefined();
    expect(rtHeader).toMatch(/HttpOnly/i);
    expect(rtHeader).toMatch(/SameSite=Lax/i);

    // Replaying the same one-time code MUST fail
    const replayRes = await request(app)
      .post('/api/auth/exchange')
      .send({ code });
    expect(replayRes.status).toBe(401);
    expect(replayRes.body.code).toBe('INVALID_EXCHANGE_CODE');

    // Expired code MUST fail
    const expiredCode = issueOneTimeExchangeCode(USERS.operator.id, -1000);
    const expiredRes = await request(app)
      .post('/api/auth/exchange')
      .send({ code: expiredCode });
    expect(expiredRes.status).toBe(401);
  });

  test('POST /api/auth/refresh rotates HttpOnly cookie, detects revoked token reuse, and /logout revokes session', async () => {
    const code = issueOneTimeExchangeCode(USERS.operator.id);
    const loginRes = await request(app).post('/api/auth/exchange').send({ code });
    const rt1 = extractCookieValue(loginRes.headers['set-cookie'], appConfig.auth.refreshCookieName);
    expect(rt1).toBeTruthy();

    // Rotate rt1 -> rt2
    const refreshRes = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', `${appConfig.auth.refreshCookieName}=${rt1}`);

    expect(refreshRes.status).toBe(200);
    expect(refreshRes.body.success).toBe(true);
    expect(typeof refreshRes.body.token).toBe('string');

    const rt2 = extractCookieValue(refreshRes.headers['set-cookie'], appConfig.auth.refreshCookieName);
    expect(rt2).toBeTruthy();
    expect(rt2).not.toBe(rt1);

    // Reusing old rt1 triggers reuse detection -> 401 AND invalidates rt2 as well!
    const reuseRes = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', `${appConfig.auth.refreshCookieName}=${rt1}`);
    expect(reuseRes.status).toBe(401);
    expect(reuseRes.body.code).toBe('REFRESH_TOKEN_REVOKED');

    const afterReuseRes = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', `${appConfig.auth.refreshCookieName}=${rt2}`);
    expect(afterReuseRes.status).toBe(401);

    // Fresh login -> logout -> cookie session revoked
    const code2 = issueOneTimeExchangeCode(USERS.operator.id);
    const login2 = await request(app).post('/api/auth/exchange').send({ code: code2 });
    const rt3 = extractCookieValue(login2.headers['set-cookie'], appConfig.auth.refreshCookieName);

    const logoutRes = await request(app)
      .post('/api/auth/logout')
      .set('Cookie', `${appConfig.auth.refreshCookieName}=${rt3}`);
    expect(logoutRes.status).toBe(200);

    const postLogoutRefresh = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', `${appConfig.auth.refreshCookieName}=${rt3}`);
    expect(postLogoutRefresh.status).toBe(401);
  });
});

describe('Milestone 1 — Full 4-Role RBAC Matrix & 4-Eyes Change Approval', () => {
  const originalRequireApproval = appConfig.auth.requireChangeApproval;

  beforeEach(() => {
    clearUserAuthCache();
    appConfig.auth.requireChangeApproval = false;
    jest.spyOn(AuditLog, 'record').mockResolvedValue(null);
    mockAuthUserLookup();
  });

  afterEach(() => {
    appConfig.auth.requireChangeApproval = originalRequireApproval;
    jest.restoreAllMocks();
    clearUserAuthCache();
  });

  test('viewer can read workspace resources but receives 403 on all write/SSH/deploy/admin endpoints', async () => {
    const token = generateToken(USERS.viewer);
    jest.spyOn(Device, 'findAllByWorkspace').mockResolvedValue({ devices: [], total: 0 });
    jest.spyOn(ConfigurationHistory, 'findStatsByDeviceIds').mockResolvedValue(new Map());

    const readDevices = await request(app)
      .get('/api/devices?noCache=true')
      .set('Authorization', `Bearer ${token}`);
    expect(readDevices.status).toBe(200);

    const blockedCalls = [
      request(app).post('/api/devices').set('Authorization', `Bearer ${token}`).send({}),
      request(app).post(`/api/devices/${DEVICE_ID}/test`).set('Authorization', `Bearer ${token}`),
      request(app).post('/api/configurations/generate').set('Authorization', `Bearer ${token}`).send({}),
      request(app).post('/api/configurations/apply').set('Authorization', `Bearer ${token}`).send({}),
      request(app).post('/api/backups').set('Authorization', `Bearer ${token}`).send({}),
      request(app).post(`/api/backups/${BACKUP_ID}/restore`).set('Authorization', `Bearer ${token}`).send({}),
      request(app).delete(`/api/backups/${BACKUP_ID}`).set('Authorization', `Bearer ${token}`),
      request(app).delete(`/api/configurations/${CONFIG_ID}`).set('Authorization', `Bearer ${token}`),
      request(app).get('/api/users').set('Authorization', `Bearer ${token}`),
    ];

    const responses = await Promise.all(blockedCalls);
    for (const res of responses) {
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FORBIDDEN_ROLE');
    }
  });

  test('operator cannot perform admin/approver actions and respects REQUIRE_CHANGE_APPROVAL gate', async () => {
    const operatorToken = generateToken(USERS.operator);
    const approverToken = generateToken(USERS.approver);

    // Admin/Approver-only routes blocked for operator
    for (const reqPromise of [
      request(app).post('/api/devices').set('Authorization', `Bearer ${operatorToken}`).send({}),
      request(app).delete(`/api/devices/${DEVICE_ID}`).set('Authorization', `Bearer ${operatorToken}`),
      request(app).post(`/api/backups/${BACKUP_ID}/restore`).set('Authorization', `Bearer ${operatorToken}`).send({}),
      request(app).delete(`/api/backups/${BACKUP_ID}`).set('Authorization', `Bearer ${operatorToken}`),
      request(app).delete(`/api/configurations/${CONFIG_ID}`).set('Authorization', `Bearer ${operatorToken}`),
      request(app).post(`/api/configurations/${CONFIG_ID}/approve`).set('Authorization', `Bearer ${operatorToken}`),
      request(app).get('/api/users').set('Authorization', `Bearer ${operatorToken}`),
    ]) {
      const res = await reqPromise;
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FORBIDDEN_ROLE');
    }

    // Enable 4-Eyes Change Approval
    appConfig.auth.requireChangeApproval = true;

    const pendingConfig = {
      id: CONFIG_ID,
      userId: USERS.operator.id,
      device_id: DEVICE_ID,
      status: 'generated',
      approval_status: 'pending',
      generated_config: 'hostname R1-APPROVED',
      deployment_config: 'hostname R1-APPROVED',
    };
    const device = {
      id: DEVICE_ID,
      name: 'R1-CORE',
      ip_address: '10.0.0.1',
      type: 'router',
    };

    jest.spyOn(ConfigurationHistory, 'findOneByWorkspace').mockResolvedValue(pendingConfig);
    jest.spyOn(Device, 'findOneByWorkspace').mockResolvedValue(device);

    // Unapproved deploy by operator -> 403 APPROVAL_REQUIRED
    const blockedDeploy = await request(app)
      .post('/api/configurations/apply')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ configuration_id: CONFIG_ID, skip_backup: true });
    expect(blockedDeploy.status).toBe(403);
    expect(blockedDeploy.body.code).toBe('APPROVAL_REQUIRED');

    // Rollback by operator while approval required -> 403 APPROVAL_REQUIRED
    const blockedRollback = await request(app)
      .post(`/api/configurations/${CONFIG_ID}/rollback`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ reason: 'test' });
    expect(blockedRollback.status).toBe(403);
    expect(blockedRollback.body.code).toBe('APPROVAL_REQUIRED');

    // Approver approves the config
    jest.spyOn(ConfigurationHistory, 'updateById').mockResolvedValue({
      ...pendingConfig,
      approval_status: 'approved',
      approved_by: USERS.approver.id,
    });
    const approveRes = await request(app)
      .post(`/api/configurations/${CONFIG_ID}/approve`)
      .set('Authorization', `Bearer ${approverToken}`)
      .send({ note: 'Verified diff' });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.configuration.approval_status).toBe('approved');

    // Once approved, operator can deploy the approved config
    ConfigurationHistory.findOneByWorkspace.mockResolvedValue({
      ...pendingConfig,
      approval_status: 'approved',
    });
    jest.spyOn(defaultSshService, 'sendConfigCommands').mockResolvedValue({
      success: true,
      output: 'OK',
      sessionReused: false,
    });

    const approvedDeploy = await request(app)
      .post('/api/configurations/apply')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ configuration_id: CONFIG_ID, skip_backup: true });
    expect(approvedDeploy.status).toBe(200);
    expect(approvedDeploy.body.success).toBe(true);

    // Approver cannot access admin-only routes
    const approverUsers = await request(app)
      .get('/api/users')
      .set('Authorization', `Bearer ${approverToken}`);
    expect(approverUsers.status).toBe(403);
  });

  test('admin can manage workspace users with last-admin and self-deletion guardrails', async () => {
    const adminToken = generateToken(USERS.admin);

    jest.spyOn(User, 'findAllByWorkspace').mockResolvedValue(Object.values(USERS));
    const listRes = await request(app)
      .get('/api/users')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.users).toHaveLength(4);

    // Cannot demote the last active admin
    jest.spyOn(User, 'findOneByWorkspace').mockResolvedValue(USERS.admin);
    jest.spyOn(User, 'countActiveAdmins').mockResolvedValue(1);
    const demoteLastAdmin = await request(app)
      .put(`/api/users/${USERS.admin.id}/role`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'operator' });
    expect(demoteLastAdmin.status).toBe(400);
    expect(demoteLastAdmin.body.code).toBe('LAST_ADMIN_PROTECTED');

    // Cannot delete self
    const selfDelete = await request(app)
      .delete(`/api/users/${USERS.admin.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(selfDelete.status).toBe(400);

    // Can promote viewer -> approver
    User.findOneByWorkspace.mockResolvedValue(USERS.viewer);
    jest.spyOn(User, 'updateRole').mockResolvedValue({ ...USERS.viewer, role: 'approver' });
    const promoteRes = await request(app)
      .put(`/api/users/${USERS.viewer.id}/role`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'approver' });
    expect(promoteRes.status).toBe(200);
    expect(promoteRes.body.user.role).toBe('approver');

    // Deleting another user revokes all their refresh sessions and succeeds
    const revokeAllSpy = jest.spyOn(RefreshSession, 'revokeAllForUser').mockResolvedValue(2);
    jest.spyOn(User, 'deleteByIdAndWorkspace').mockResolvedValue({
      id: USERS.viewer.id,
      email: USERS.viewer.email,
      name: USERS.viewer.name,
      role: 'viewer',
    });
    const deleteRes = await request(app)
      .delete(`/api/users/${USERS.viewer.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(deleteRes.status).toBe(200);
    expect(revokeAllSpy).toHaveBeenCalledWith(USERS.viewer.id);
  });
});
