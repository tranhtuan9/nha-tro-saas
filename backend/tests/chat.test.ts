import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcrypt';
import app from '../src/app';
import { prismaSystem } from '../src/lib/db';
import { TenantStatus, UserRole, UserStatus } from '@prisma/client';

describe('Module Chat Chủ trọ - Người thuê (/api/chat)', () => {
  const ts = Date.now();
  const PASSWORD = 'Password123!';

  let planId = '';
  let tenantAId = '';
  let tenantBId = '';
  let landlordAToken = '';
  let landlordBToken = '';
  let renterA1Id = '';
  let renterA1Token = '';
  let renterA2Id = '';
  let renterA2Token = '';
  let adminToken = '';

  function auth(token: string) {
    return { Authorization: `Bearer ${token}` };
  }

  beforeAll(async () => {
    const hash = await bcrypt.hash(PASSWORD, 10);
    const now = new Date();
    const end = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

    const plan = await prismaSystem.plan.create({
      data: {
        name: `Gói Chat ${ts}`,
        maxProperties: 5,
        maxRooms: 20,
        price: 100000,
        durationDays: 30,
        isActive: true,
      },
    });
    planId = plan.id;

    const adminEmail = `chat.admin.${ts}@example.com`;
    await prismaSystem.user.create({
      data: {
        tenantId: null,
        email: adminEmail,
        passwordHash: hash,
        fullName: 'Admin Chat',
        role: UserRole.ADMIN,
        status: UserStatus.ACTIVE,
      },
    });
    adminToken = (await request(app).post('/api/auth/login').send({ email: adminEmail, password: PASSWORD })).body.data.token;

    const tA = await prismaSystem.tenant.create({
      data: { name: `Tenant Chat A ${ts}`, planId, status: TenantStatus.ACTIVE, subscriptionStart: now, subscriptionEnd: end },
    });
    tenantAId = tA.id;
    const tB = await prismaSystem.tenant.create({
      data: { name: `Tenant Chat B ${ts}`, planId, status: TenantStatus.ACTIVE, subscriptionStart: now, subscriptionEnd: end },
    });
    tenantBId = tB.id;

    const lAEmail = `chat.ll.a.${ts}@example.com`;
    const lBEmail = `chat.ll.b.${ts}@example.com`;
    const rA1Email = `chat.r.a1.${ts}@example.com`;
    const rA2Email = `chat.r.a2.${ts}@example.com`;

    await prismaSystem.user.create({
      data: { tenantId: tenantAId, email: lAEmail, passwordHash: hash, fullName: 'Chủ trọ A', role: UserRole.LANDLORD, status: UserStatus.ACTIVE },
    });
    await prismaSystem.user.create({
      data: { tenantId: tenantBId, email: lBEmail, passwordHash: hash, fullName: 'Chủ trọ B', role: UserRole.LANDLORD, status: UserStatus.ACTIVE },
    });
    const rA1 = await prismaSystem.user.create({
      data: { tenantId: tenantAId, email: rA1Email, passwordHash: hash, fullName: 'Người thuê A1', role: UserRole.RENTER, status: UserStatus.ACTIVE },
    });
    renterA1Id = rA1.id;
    const rA2 = await prismaSystem.user.create({
      data: { tenantId: tenantAId, email: rA2Email, passwordHash: hash, fullName: 'Người thuê A2', role: UserRole.RENTER, status: UserStatus.ACTIVE },
    });
    renterA2Id = rA2.id;

    landlordAToken = (await request(app).post('/api/auth/login').send({ email: lAEmail, password: PASSWORD })).body.data.token;
    landlordBToken = (await request(app).post('/api/auth/login').send({ email: lBEmail, password: PASSWORD })).body.data.token;
    renterA1Token = (await request(app).post('/api/auth/login').send({ email: rA1Email, password: PASSWORD })).body.data.token;
    renterA2Token = (await request(app).post('/api/auth/login').send({ email: rA2Email, password: PASSWORD })).body.data.token;
  });

  afterAll(async () => {
    for (const tenantId of [tenantAId, tenantBId]) {
      if (!tenantId) continue;
      await prismaSystem.chatMessage.deleteMany({ where: { tenantId } });
      await prismaSystem.chatThread.deleteMany({ where: { tenantId } });
      await prismaSystem.user.deleteMany({ where: { tenantId } });
      await prismaSystem.tenant.delete({ where: { id: tenantId } });
    }
    await prismaSystem.user.deleteMany({ where: { email: `chat.admin.${ts}@example.com` } });
    if (planId) await prismaSystem.plan.delete({ where: { id: planId } });
    await prismaSystem.$disconnect();
  });

  it('ADMIN bị chặn 403; thiếu token 401', async () => {
    expect((await request(app).get('/api/chat/threads')).status).toBe(401);
    expect((await request(app).get('/api/chat/threads').set(auth(adminToken))).status).toBe(403);
  });

  it('Renter A1 nhắn tin với Chủ trọ A, Landlord đọc & trả lời, đánh dấu đã đọc; Renter A2 & Landlord B bị chặn 404', async () => {
    // Renter A1 lấy/tạo thread với Chủ trọ A
    const rThreads = await request(app).get('/api/chat/threads').set(auth(renterA1Token));
    expect(rThreads.status).toBe(200);
    expect(rThreads.body.data).toHaveLength(1);
    const threadId = rThreads.body.data[0].id as string;

    // Renter A1 gửi tin nhắn
    const send1 = await request(app)
      .post(`/api/chat/threads/${threadId}/messages`)
      .set(auth(renterA1Token))
      .send({ content: 'Chủ trọ ơi cho em hỏi tiền điện tháng này.' });
    expect(send1.status).toBe(201);

    // Renter A2 cùng Tenant không xem/gửi được vào thread của A1
    expect((await request(app).get(`/api/chat/threads/${threadId}/messages`).set(auth(renterA2Token))).status).toBe(404);
    expect(
      (await request(app).post(`/api/chat/threads/${threadId}/messages`).set(auth(renterA2Token)).send({ content: 'Xem trộm' })).status
    ).toBe(404);

    // Landlord Tenant B không thấy thread của Tenant A
    expect((await request(app).get(`/api/chat/threads/${threadId}/messages`).set(auth(landlordBToken))).status).toBe(404);

    // Landlord A thấy unreadCount = 1, đọc tin nhắn và đánh dấu đã đọc
    const lThreads = await request(app).get('/api/chat/threads').set(auth(landlordAToken));
    expect(lThreads.status).toBe(200);
    const tA1 = lThreads.body.data.find((t: any) => t.id === threadId);
    expect(tA1.unreadCount).toBe(1);

    const readRes = await request(app).patch(`/api/chat/threads/${threadId}/read`).set(auth(landlordAToken));
    expect(readRes.status).toBe(200);
    expect(readRes.body.data.updatedCount).toBe(1);

    // Landlord A mở thread với Renter A2 (chưa từng nhắn) -> 200 idempotent
    const openA2 = await request(app).post('/api/chat/threads').set(auth(landlordAToken)).send({ renterId: renterA2Id });
    expect(openA2.status).toBe(200);
    expect(openA2.body.data.renterId).toBe(renterA2Id);

    // Tham số rỗng (không text, không ảnh, không thẻ) -> 400
    expect(
      (await request(app).post(`/api/chat/threads/${threadId}/messages`).set(auth(landlordAToken)).send({ content: '   ' })).status
    ).toBe(400);

    // Gửi kèm ảnh hợp lệ
    const samplePng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const imgMsg = await request(app)
      .post(`/api/chat/threads/${threadId}/messages`)
      .set(auth(renterA1Token))
      .send({ content: '', attachments: [samplePng] });
    expect(imgMsg.status).toBe(201);
    expect(imgMsg.body.data.attachmentUrls).toHaveLength(1);
    expect(imgMsg.body.data.attachmentUrls[0]).toMatch(/^\/uploads\/chat\/renter-.*\.png$/);

    // Kiểm tra /api/chat/unread-count của Landlord A
    const unreadRes = await request(app).get('/api/chat/unread-count').set(auth(landlordAToken));
    expect(unreadRes.status).toBe(200);
    expect(unreadRes.body.data.unreadCount).toBe(1);

    // Kiểm tra share-options
    const shareRes = await request(app)
      .get(`/api/chat/threads/${threadId}/share-options`)
      .set(auth(landlordAToken));
    expect(shareRes.status).toBe(200);
    expect(Array.isArray(shareRes.body.data.invoices)).toBe(true);
    expect(Array.isArray(shareRes.body.data.contracts)).toBe(true);
    expect(renterA1Id).toBeTruthy();
  });
});
