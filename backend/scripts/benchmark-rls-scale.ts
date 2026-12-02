import { prismaAppUser, prismaSystem, getTenantDb } from '../src/lib/db';

const BENCH_PREFIX = '__SCALE_BENCH__';
const TENANT_COUNT = Number(process.env.SCALE_TENANTS ?? 10000);
const ROOMS_PER_TENANT = Number(process.env.SCALE_ROOMS_PER_TENANT ?? 20);

async function cleanupBenchmarkData(): Promise<void> {
  await prismaSystem.$executeRaw`
    DELETE FROM rooms
    WHERE tenant_id IN (SELECT id FROM tenants WHERE name LIKE ${BENCH_PREFIX + '%'})
  `;
  await prismaSystem.$executeRaw`
    DELETE FROM properties
    WHERE tenant_id IN (SELECT id FROM tenants WHERE name LIKE ${BENCH_PREFIX + '%'})
  `;
  await prismaSystem.$executeRaw`
    DELETE FROM tenants
    WHERE name LIKE ${BENCH_PREFIX + '%'}
  `;
}

async function main(): Promise<void> {
  const totalRoomsTarget = TENANT_COUNT * ROOMS_PER_TENANT;
  console.log('=== KIỂM TRA HIỆU NĂNG INDEX & POSTGRESQL RLS Ở QUY MÔ LỚN (LOCAL) ===');
  console.log(`Mục tiêu: ${TENANT_COUNT.toLocaleString()} Tenant | ${totalRoomsTarget.toLocaleString()} dòng bảng rooms\n`);

  // Dọn dẹp tàn dư nếu lần chạy trước bị ngắt giữa chừng
  await cleanupBenchmarkData();

  try {
    const plan = await prismaSystem.plan.findFirstOrThrow({
      select: { id: true },
    });

    const seedStart = performance.now();

    // 1. Tạo hàng loạt Tenant giả lập (dùng prismaSystem BYPASSRLS để seed dữ liệu)
    const insertedTenants = await prismaSystem.$queryRaw<Array<{ id: string }>>`
      INSERT INTO tenants (name, plan_id, status, subscription_start, subscription_end)
      SELECT
        ${BENCH_PREFIX} || 'Tenant_' || g,
        ${plan.id}::uuid,
        'ACTIVE'::tenant_status,
        CURRENT_DATE,
        CURRENT_DATE + INTERVAL '30 days'
      FROM generate_series(1, ${TENANT_COUNT}) AS g
      RETURNING id
    `;

    // 2. Mỗi Tenant tạo 1 Property
    await prismaSystem.$executeRaw`
      INSERT INTO properties (tenant_id, name, address, electricity_unit_price, water_unit_price)
      SELECT
        t.id,
        ${BENCH_PREFIX} || 'Property',
        'Địa chỉ thử nghiệm hiệu năng',
        3500,
        20000
      FROM tenants t
      WHERE t.name LIKE ${BENCH_PREFIX + '%'}
    `;

    // 3. Mỗi Property tạo ROOMS_PER_TENANT phòng
    await prismaSystem.$executeRaw`
      INSERT INTO rooms (tenant_id, property_id, room_code, base_price, area_m2, status)
      SELECT
        p.tenant_id,
        p.id,
        'P' || g,
        3000000,
        25,
        'AVAILABLE'::room_status
      FROM properties p
      CROSS JOIN generate_series(1, ${ROOMS_PER_TENANT}) AS g
      WHERE p.name = ${BENCH_PREFIX + 'Property'}
    `;

    // Cập nhật thống kê cho Query Planner của PostgreSQL
    await prismaSystem.$executeRaw`ANALYZE rooms`;

    const seedDurationSec = ((performance.now() - seedStart) / 1000).toFixed(2);
    const totalRows = await prismaSystem.room.count();
    console.log(`✓ Đã bơm xong dữ liệu giả trong ${seedDurationSec}s (Tổng số dòng bảng rooms hiện tại: ${totalRows.toLocaleString()})\n`);

    const sampleTenantId = insertedTenants[Math.floor(insertedTenants.length / 2)].id;

    // 4. Chạy EXPLAIN ANALYZE dưới quyền app_user (bị RLS cưỡng chế)
    console.log('--- 1. KẾ HOẠCH THỰC THI SQL (EXPLAIN ANALYZE) VỚI ROLE app_user ---');
    const planLines = await prismaAppUser.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant', ${sampleTenantId}, true)`;
      await tx.$executeRaw`SELECT set_config('app.current_role', 'LANDLORD', true)`;

      // Câu SQL cố tình KHÔNG viết WHERE tenant_id để chứng minh RLS tự ép Index Scan
      return tx.$queryRawUnsafe<Array<{ 'QUERY PLAN': string }>>(
        `EXPLAIN (ANALYZE, BUFFERS) SELECT id, room_code, base_price FROM rooms ORDER BY created_at DESC LIMIT 20`
      );
    });

    for (const row of planLines) {
      console.log(' ', row['QUERY PLAN']);
    }

    // 5. Đo thời gian truy vấn thật qua Prisma Extension getTenantDb
    console.log('\n--- 2. ĐO ĐỘ TRỄ TRUY VẤN QUA PRISMA EXTENSION (getTenantDb) ---');
    const db = getTenantDb({ tenantId: sampleTenantId, role: 'LANDLORD' });
    const latencies: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      const rows = await db.room.findMany({ take: 20, orderBy: { createdAt: 'desc' } });
      latencies.push(performance.now() - t0);
      if (i === 0) {
        console.log(`  Số dòng trả về cho 1 Tenant: ${rows.length} (cô lập đúng trong tổng ${totalRows.toLocaleString()} dòng)`);
      }
    }

    const avgMs = (latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(2);
    const minMs = Math.min(...latencies).toFixed(2);
    const maxMs = Math.max(...latencies).toFixed(2);
    console.log(`  Độ trễ trung bình (20 lần gọi): ${avgMs} ms (min ${minMs} ms | max ${maxMs} ms)`);
  } finally {
    console.log('\nĐang dọn dẹp toàn bộ dữ liệu giả lập...');
    await cleanupBenchmarkData();
    console.log('✓ Đã xóa sạch dữ liệu benchmark, CSDL demo nguyên vẹn.');
    await prismaAppUser.$disconnect();
    await prismaSystem.$disconnect();
  }
}

main().catch((err) => {
  console.error('Lỗi khi chạy benchmark:', err);
  process.exit(1);
});
