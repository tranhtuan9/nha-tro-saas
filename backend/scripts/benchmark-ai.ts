import '../src/config/env';
import { performance } from 'node:perf_hooks';
import request from 'supertest';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import {
  ContractStatus,
  InvoiceStatus,
  RoomStatus,
  TenantStatus,
  UserRole,
  UserStatus,
} from '@prisma/client';
import app from '../src/app';
import { prismaSystem } from '../src/lib/db';
import {
  setLlmClient,
  type LlmClient,
  type LlmGenerateRequest,
  type LlmGenerateResult,
} from '../src/lib/llm';
import { getCurrentYearMonth } from '../src/lib/timezone';
import { getInvoiceSummary } from '../src/modules/invoices/service';

type Mode = 'mock' | 'real';

interface BenchmarkRow {
  task: string;
  kind: 'read' | 'write';
  uiSteps: number;
  uiDetail: string;
  aiSteps: number;
  aiDetail: string;
  chatMs: number;
  confirmMs: number;
  totalMs: number;
  correct: boolean;
  expected: string;
}

function textReply(text: string): LlmGenerateResult {
  return { reply: text, functionCalls: [] };
}

function callTool(name: string, args: Record<string, unknown>): LlmGenerateResult {
  return { reply: null, functionCalls: [{ name, args, id: `bench-${name}` }] };
}

class ScriptedLlmClient implements LlmClient {
  private queue: LlmGenerateResult[] = [];

  push(...results: LlmGenerateResult[]): void {
    this.queue.push(...results);
  }

  async generate(
    _request: LlmGenerateRequest,
    _options: { timeoutMs: number }
  ): Promise<LlmGenerateResult> {
    return this.queue.shift() ?? textReply('Đã xử lý yêu cầu.');
  }
}

function resolveMode(): Mode {
  const requested = process.env.BENCHMARK_LLM;
  if (requested === 'mock') return 'mock';
  if (requested === 'real') {
    if (!process.env.GEMINI_API_KEY) throw new Error('BENCHMARK_LLM=real nhưng thiếu GEMINI_API_KEY');
    return 'real';
  }
  return process.env.GEMINI_API_KEY ? 'real' : 'mock';
}

function printAsciiTable(headers: string[], rows: string[][]): void {
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...rows.map((row) => row[index].length))
  );
  const render = (cells: string[]) =>
    `| ${cells.map((cell, index) => cell.padEnd(widths[index])).join(' | ')} |`;
  console.log(render(headers));
  console.log('| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |');
  for (const row of rows) console.log(render(row));
}

async function main(): Promise<void> {
  const mode = resolveMode();
  const scripted = new ScriptedLlmClient();
  if (mode === 'mock') setLlmClient(scripted);

  const suffix = Date.now();
  const current = getCurrentYearMonth();
  const month = `${current.year}-${String(current.month).padStart(2, '0')}`;
  const monthStart = new Date(Date.UTC(current.year, current.month - 1, 1));
  const previousMonthStart = new Date(Date.UTC(current.year, current.month - 2, 1));
  const nextMonthStart = new Date(Date.UTC(current.year, current.month, 1));
  const nextYearStart = new Date(Date.UTC(current.year + 1, current.month, 1));
  const contractEnd = new Date(Date.UTC(current.year + 1, current.month - 1, 1));
  const dueDate = new Date(Date.UTC(current.year, current.month, 5));

  const password = 'Benchmark@123';
  const passwordHash = await bcrypt.hash(password, 10);
  const plan = await prismaSystem.plan.create({
    data: {
      name: `Benchmark AI ${suffix}`,
      maxProperties: 5,
      maxRooms: 50,
      price: 0,
      durationDays: 30,
      isActive: true,
    },
  });
  const tenant = await prismaSystem.tenant.create({
    data: {
      name: `Tenant benchmark AI ${suffix}`,
      planId: plan.id,
      status: TenantStatus.ACTIVE,
      subscriptionStart: new Date(),
      subscriptionEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    },
  });
  const tenantId = tenant.id;

  const property = await prismaSystem.property.create({
    data: {
      tenantId,
      name: `Nhà trọ benchmark ${suffix}`,
      address: `Địa chỉ benchmark ${suffix}`,
      electricityUnitPrice: 3500,
      waterUnitPrice: 20000,
      isActive: true,
    },
  });
  const service = await prismaSystem.service.create({
    data: {
      tenantId,
      propertyId: property.id,
      name: `Internet benchmark ${suffix}`,
      unit: 'tháng',
      unitPrice: 50000,
      isActive: true,
    },
  });
  const serviceName = service.name;

  const landlord = await prismaSystem.user.create({
    data: {
      tenantId,
      email: `landlord.bench.${suffix}@example.com`,
      passwordHash,
      fullName: 'Chủ trọ benchmark',
      role: UserRole.LANDLORD,
      status: UserStatus.ACTIVE,
    },
  });
  const renter = await prismaSystem.user.create({
    data: {
      tenantId,
      email: `renter.bench.${suffix}@example.com`,
      passwordHash,
      fullName: 'Người thuê benchmark',
      phone: '0909000001',
      role: UserRole.RENTER,
      status: UserStatus.ACTIVE,
    },
  });
  const token = jwt.sign(
    { userId: landlord.id, tenantId, role: 'LANDLORD', email: landlord.email },
    process.env.JWT_SECRET || 'your_jwt_secret_key_here',
    { expiresIn: '1h' }
  );
  const context = { tenantId, userId: landlord.id, role: 'LANDLORD' as const };

  const vacantCode = `BVAC${suffix}`;
  const unpaidCode = `BUNP${suffix}`;
  const billCode = `BILV${suffix}`;
  const statusCode = `BSTA${suffix}`;
  const contractCode = `BCON${suffix}`;

  const vacantRoom = await prismaSystem.room.create({
    data: { tenantId, propertyId: property.id, roomCode: vacantCode, areaM2: 20, basePrice: 3000000, status: RoomStatus.AVAILABLE },
  });
  const statusRoom = await prismaSystem.room.create({
    data: { tenantId, propertyId: property.id, roomCode: statusCode, areaM2: 20, basePrice: 3000000, status: RoomStatus.AVAILABLE },
  });
  const contractRoom = await prismaSystem.room.create({
    data: { tenantId, propertyId: property.id, roomCode: contractCode, areaM2: 20, basePrice: 3000000, status: RoomStatus.AVAILABLE },
  });

  const unpaidRoom = await prismaSystem.room.create({
    data: { tenantId, propertyId: property.id, roomCode: unpaidCode, areaM2: 20, basePrice: 3000000, status: RoomStatus.OCCUPIED },
  });
  const unpaidContract = await prismaSystem.contract.create({
    data: {
      tenantId,
      roomId: unpaidRoom.id,
      renterId: renter.id,
      startDate: previousMonthStart,
      endDate: contractEnd,
      monthlyRent: 3000000,
      deposit: 0,
      status: ContractStatus.ACTIVE,
    },
  });
  const unpaidReading = await prismaSystem.meterReading.create({
    data: {
      tenantId,
      roomId: unpaidRoom.id,
      billingMonth: monthStart,
      electricityIndex: 110,
      waterIndex: 12,
      electricityUsage: 10,
      waterUsage: 2,
    },
  });
  await prismaSystem.invoice.create({
    data: {
      tenantId,
      contractId: unpaidContract.id,
      meterReadingId: unpaidReading.id,
      billingMonth: monthStart,
      electricityUnitPrice: 3500,
      waterUnitPrice: 20000,
      rentAmount: 3000000,
      electricityAmount: 35000,
      waterAmount: 40000,
      serviceAmount: 50000,
      totalAmount: 3125000,
      status: InvoiceStatus.UNPAID,
      issueDate: monthStart,
      dueDate,
    },
  });

  const billRoom = await prismaSystem.room.create({
    data: { tenantId, propertyId: property.id, roomCode: billCode, areaM2: 20, basePrice: 3000000, status: RoomStatus.OCCUPIED },
  });
  const billContract = await prismaSystem.contract.create({
    data: {
      tenantId,
      roomId: billRoom.id,
      renterId: renter.id,
      startDate: previousMonthStart,
      endDate: contractEnd,
      monthlyRent: 3000000,
      deposit: 0,
      status: ContractStatus.ACTIVE,
    },
  });
  await prismaSystem.meterReading.create({
    data: {
      tenantId,
      roomId: billRoom.id,
      billingMonth: monthStart,
      electricityIndex: 110,
      waterIndex: 12,
      electricityUsage: 10,
      waterUsage: 2,
    },
  });

  const summary = await getInvoiceSummary(context, { month });
  const summaryMarker = `phát hành ${String(summary.issuedCount)} hóa đơn, chưa thu ${String(summary.unpaidTotal)}`;

  const rows: BenchmarkRow[] = [];
  const ui = {
    vacant: { steps: 3, detail: 'Sidebar Nhà trọ & phòng → tab Danh sách phòng → lọc Còn trống' },
    unpaid: { steps: 3, detail: 'Sidebar Hóa đơn → lọc Chưa thanh toán → lọc Quá hạn' },
    revenue: { steps: 1, detail: 'Sidebar Hóa đơn → đọc các KPI tổng hợp' },
    status: { steps: 4, detail: 'Sidebar → tab Danh sách phòng → tìm phòng → bấm bảo trì + xác nhận' },
    invoice: { steps: 6, detail: 'Sidebar Hóa đơn → Lập hóa đơn → nhà trọ → phòng → dịch vụ/kỳ → xác nhận' },
    contract: { steps: 8, detail: 'Sidebar Người thuê & hợp đồng → tab Hợp đồng → Tạo hợp đồng → phòng → người thuê → 2 ngày → tiền thuê → gửi' },
  };
  const ai = {
    read: { steps: 2, detail: 'Vào màn hình Trợ lý AI → nhập câu lệnh' },
    write: { steps: 3, detail: 'Vào màn hình Trợ lý AI → nhập câu lệnh → bấm Xác nhận' },
  };

  async function runTask(input: {
    task: string;
    kind: 'read' | 'write';
    message: string;
    scripted: LlmGenerateResult[];
    uiSteps: number;
    uiDetail: string;
    expected: string;
    verify: (chatBody: Record<string, unknown>, confirmBody?: Record<string, unknown>) => Promise<boolean>;
  }): Promise<void> {
    if (mode === 'mock') scripted.push(...input.scripted);
    const started = performance.now();
    const chatResponse = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ message: input.message });
    const chatMs = performance.now() - started;

    let confirmMs = 0;
    let confirmBody: Record<string, unknown> | undefined;
    if (input.kind === 'write' && chatResponse.status === 200 && chatResponse.body.proposal) {
      const confirmStarted = performance.now();
      const confirmResponse = await request(app)
        .post(`/api/ai/proposals/${chatResponse.body.proposal.id}/confirm`)
        .set('Authorization', `Bearer ${token}`)
        .send({});
      confirmMs = performance.now() - confirmStarted;
      confirmBody = confirmResponse.body as Record<string, unknown>;
    }

    const correct = await input.verify(
      chatResponse.body as Record<string, unknown>,
      confirmBody
    );
    rows.push({
      task: input.task,
      kind: input.kind,
      uiSteps: input.uiSteps,
      uiDetail: input.uiDetail,
      aiSteps: input.kind === 'write' ? ai.write.steps : ai.read.steps,
      aiDetail: input.kind === 'write' ? ai.write.detail : ai.read.detail,
      chatMs,
      confirmMs,
      totalMs: chatMs + confirmMs,
      correct,
      expected: input.expected,
    });
  }

  try {
    await runTask({
      task: 'Tìm phòng trống',
      kind: 'read',
      message: `Cho tôi danh sách phòng trống của nhà trọ ${property.name}`,
      scripted: [
        callTool('getVacantRooms', { propertyName: property.name }),
        textReply(`Phòng trống gồm ${vacantCode}, ${statusCode}, ${contractCode}.`),
      ],
      uiSteps: ui.vacant.steps,
      uiDetail: ui.vacant.detail,
      expected: `reply chứa ${vacantCode}, không tạo đề xuất`,
      verify: async (body) =>
        body.reply === undefined
          ? false
          : String(body.reply).includes(vacantCode) && body.proposal === null,
    });

    await runTask({
      task: 'Xem hóa đơn chưa thu',
      kind: 'read',
      message: `Liệt kê hóa đơn chưa thanh toán kỳ ${month}`,
      scripted: [
        callTool('getUnpaidInvoices', { billingMonth: month }),
        textReply(`Kỳ ${month} có hóa đơn chưa thu của phòng ${unpaidCode}, tổng 3125000.`),
      ],
      uiSteps: ui.unpaid.steps,
      uiDetail: ui.unpaid.detail,
      expected: `reply chứa ${unpaidCode} và ${month}, không tạo đề xuất`,
      verify: async (body) =>
        String(body.reply ?? '').includes(unpaidCode) &&
        String(body.reply ?? '').includes(month) &&
        body.proposal === null,
    });

    await runTask({
      task: 'Xem doanh thu tháng',
      kind: 'read',
      message: `Cho tôi tổng hợp doanh thu hóa đơn kỳ ${month}`,
      scripted: [
        callTool('getMonthlyRevenue', { month }),
        textReply(`Doanh thu kỳ ${month}: ${summaryMarker}.`),
      ],
      uiSteps: ui.revenue.steps,
      uiDetail: ui.revenue.detail,
      expected: `reply chứa ${month} và ${summaryMarker}, không tạo đề xuất`,
      verify: async (body) => {
        const normalized = String(body.reply ?? '').replace(/\./g, '');
        return (
          normalized.includes(month) &&
          normalized.includes(String(summary.issuedCount)) &&
          normalized.includes(String(summary.unpaidTotal)) &&
          body.proposal === null
        );
      },
    });

    await runTask({
      task: 'Đổi trạng thái phòng',
      kind: 'write',
      message: `Chuyển phòng ${statusCode} sang trạng thái MAINTENANCE`,
      scripted: [
        callTool('setRoomStatus', { roomCode: statusCode, status: 'MAINTENANCE' }),
        textReply('Đã tạo đề xuất đưa phòng vào bảo trì, chờ xác nhận.'),
      ],
      uiSteps: ui.status.steps,
      uiDetail: ui.status.detail,
      expected: `đề xuất setRoomStatus, confirm EXECUTED, phòng ${statusCode} = MAINTENANCE`,
      verify: async (body, confirm) => {
        const room = await prismaSystem.room.findUnique({ where: { id: statusRoom.id } });
        return (
          (body.proposal as { actionType?: string } | undefined)?.actionType === 'setRoomStatus' &&
          (confirm?.data as { status?: string } | undefined)?.status === 'EXECUTED' &&
          room?.status === RoomStatus.MAINTENANCE
        );
      },
    });

    await runTask({
      task: 'Lập hóa đơn + dịch vụ',
      kind: 'write',
      message: `Lập hóa đơn kỳ ${month} cho phòng ${billCode} kèm dịch vụ ${serviceName} số lượng 1`,
      scripted: [
        callTool('createInvoice', {
          roomCode: billCode,
          billingMonth: month,
          serviceNames: [{ name: serviceName, quantity: 1 }],
        }),
        textReply('Đã tạo đề xuất lập hóa đơn kèm dịch vụ, chờ xác nhận.'),
      ],
      uiSteps: ui.invoice.steps,
      uiDetail: ui.invoice.detail,
      expected: `đề xuất createInvoice, confirm EXECUTED, hóa đơn mới tổng 3125000`,
      verify: async (body, confirm) => {
        const count = await prismaSystem.invoice.count({ where: { contractId: billContract.id } });
        return (
          (body.proposal as { actionType?: string } | undefined)?.actionType === 'createInvoice' &&
          (confirm?.data as { status?: string } | undefined)?.status === 'EXECUTED' &&
          count === 1
        );
      },
    });

    await runTask({
      task: 'Tạo hợp đồng',
      kind: 'write',
      message: `Tạo hợp đồng cho phòng ${contractCode} với người thuê tên ${renter.fullName}, từ ${nextMonthStart.toISOString().slice(0, 10)} đến ${nextYearStart.toISOString().slice(0, 10)}, tiền thuê 3200000`,
      scripted: [
        callTool('createContract', {
          roomCode: contractCode,
          renterName: renter.fullName,
          startDate: nextMonthStart.toISOString().slice(0, 10),
          endDate: nextYearStart.toISOString().slice(0, 10),
          monthlyRent: 3200000,
        }),
        textReply('Đã tạo đề xuất hợp đồng, chờ xác nhận.'),
      ],
      uiSteps: ui.contract.steps,
      uiDetail: ui.contract.detail,
      expected: `đề xuất createContract, confirm EXECUTED, phòng ${contractCode} = OCCUPIED`,
      verify: async (body, confirm) => {
        const room = await prismaSystem.room.findUnique({ where: { id: contractRoom.id } });
        return (
          (body.proposal as { actionType?: string } | undefined)?.actionType === 'createContract' &&
          (confirm?.data as { status?: string } | undefined)?.status === 'EXECUTED' &&
          room?.status === RoomStatus.OCCUPIED
        );
      },
    });
  } finally {
    await prismaSystem.aiMessage.deleteMany({ where: { tenantId } });
    await prismaSystem.aiConversation.deleteMany({ where: { tenantId } });
    await prismaSystem.auditLog.deleteMany({ where: { tenantId } });
    await prismaSystem.notification.deleteMany({ where: { tenantId } });
    await prismaSystem.invoiceLineItem.deleteMany({ where: { tenantId } });
    await prismaSystem.invoice.deleteMany({ where: { tenantId } });
    await prismaSystem.meterReading.deleteMany({ where: { tenantId } });
    await prismaSystem.contract.deleteMany({ where: { tenantId } });
    await prismaSystem.room.deleteMany({ where: { tenantId } });
    await prismaSystem.service.deleteMany({ where: { tenantId } });
    await prismaSystem.user.deleteMany({ where: { tenantId } });
    await prismaSystem.property.deleteMany({ where: { tenantId } });
    await prismaSystem.tenant.delete({ where: { id: tenantId } });
    await prismaSystem.plan.delete({ where: { id: plan.id } });
    await prismaSystem.$disconnect();
  }

  const correctCount = rows.filter((row) => row.correct).length;
  console.log(`Chế độ LLM: ${mode === 'real' ? 'Gemini thật theo GEMINI_API_KEY trong .env' : 'mock xác định'}`);
  console.log(`Kỳ đo: ${month} | tenant benchmark: ${tenantId}`);
  printAsciiTable(
    ['Tác vụ', 'UI', 'AI', 'Chat(ms)', 'Confirm(ms)', 'Tổng(ms)', 'Tiết kiệm', 'Đúng'],
    rows.map((row) => [
      row.task,
      String(row.uiSteps),
      String(row.aiSteps),
      String(Math.round(row.chatMs)),
      String(Math.round(row.confirmMs)),
      String(Math.round(row.totalMs)),
      String(row.uiSteps - row.aiSteps),
      row.correct ? 'Đúng' : 'Sai',
    ])
  );
  const avgUi = rows.reduce((sum, row) => sum + row.uiSteps, 0) / rows.length;
  const avgAi = rows.reduce((sum, row) => sum + row.aiSteps, 0) / rows.length;
  const avgMs = rows.reduce((sum, row) => sum + row.totalMs, 0) / rows.length;
  console.log(
    `Tỷ lệ đúng: ${correctCount}/${rows.length} (${((correctCount / rows.length) * 100).toFixed(1)}%)`
  );
  console.log(
    `Trung bình: UI ${avgUi.toFixed(1)} bước, AI ${avgAi.toFixed(1)} bước, AI ${avgMs.toFixed(0)} ms/tác vụ`
  );

  if (correctCount !== rows.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
