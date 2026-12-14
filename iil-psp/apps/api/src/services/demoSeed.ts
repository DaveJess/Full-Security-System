import { prisma } from "../config/infra";
import { FacilityType, ZoneType, ProductType, SupplierTier, TruckStatus, SignalState, FlowDirection, PassSequence, PassType, VisitStatus, ScanDirection, ScanResult, AlertStatus, SensorType, UserRole } from "@prisma/client";
import { hashNin, randomToken } from "../utils/crypto";
import { hashPassword } from "../utils/password";
import { enrollEmbedding } from "./biometricService";
import { recomputeQueue } from "./atcQueueService";
import { hashTemplate, setBilling, toDay } from "./guardService";
import { PrismaClient, type DutyPost } from "@prisma/client";


/** Re-runnable: refreshes all SEED-* demo data relative to "now". Run with: npm run seed */
const mins = (m: number): Date => new Date(Date.now() + m * 60_000);
const fac = (code: string) => prisma.facility.findUniqueOrThrow({ where: { code } });

async function baseData(): Promise<void> {
  const facilities: { code: string; name: string; type: FacilityType; hectares?: number }[] = [
    { code: "LAGOS", name: "Lagos Processing Complex", type: FacilityType.FACTORY },
    { code: "IBADAN1", name: "Ibadan Depot 1", type: FacilityType.DEPOT },
    { code: "IBADAN2", name: "Ibadan Depot 2", type: FacilityType.DEPOT },
    { code: "OKIIRI", name: "Okiiri Staging Yard", type: FacilityType.STAGING_YARD },
    ...[1, 2, 3, 4, 5].map((n) => ({ code: `CRFARM${n}`, name: `Cross River Farm ${n}`, type: FacilityType.FARM, hectares: 2000 })),
  ];
  for (const f of facilities) await prisma.facility.upsert({ where: { code: f.code }, update: {}, create: f });

  const lagos = await fac("LAGOS");
  const zones: { code: string; name: string; type: ZoneType; restricted: boolean }[] = [
    { code: "LAGOS-GATE", name: "Lagos Main Gate", type: ZoneType.GATE, restricted: false },
    { code: "LAGOS-WB", name: "Lagos Weighbridge", type: ZoneType.WEIGHBRIDGE, restricted: false },
    { code: "LAGOS-WH", name: "Lagos Warehouse", type: ZoneType.WAREHOUSE, restricted: true },
    { code: "LAGOS-PROD", name: "Lagos Production Floor", type: ZoneType.PRODUCTION_FLOOR, restricted: true },
    { code: "LAGOS-LOCKER", name: "Lagos Changing Rooms", type: ZoneType.LOCKER_ROOM, restricted: true },
    { code: "LAGOS-PERIM-N", name: "Lagos Perimeter North", type: ZoneType.PERIMETER_SECTOR, restricted: true },
    { code: "LAGOS-PERIM-S", name: "Lagos Perimeter South", type: ZoneType.PERIMETER_SECTOR, restricted: true },
    { code: "LAGOS-PERIM-E", name: "Lagos Perimeter East", type: ZoneType.PERIMETER_SECTOR, restricted: true },
    { code: "LAGOS-PERIM-W", name: "Lagos Perimeter West", type: ZoneType.PERIMETER_SECTOR, restricted: true },
  ];
  for (const z of zones) await prisma.zone.upsert({ where: { code: z.code }, update: {}, create: { ...z, facilityId: lagos.id } });

  if (!(await prisma.algorithmConfig.findFirst({ where: { isActive: true } }))) {
    await prisma.algorithmConfig.create({
      data: { name: "Default operations algorithm", isActive: true, storageModeActive: false, depotWeight: 20, contractSupplierWeight: 60, spotSupplierWeight: 80, slotGraceMinutes: 15, autoReorderEnabled: true, updatedBy: "seed" },
    });
  }

  const products = Object.values(ProductType);
  for (const code of ["LAGOS", "IBADAN1", "IBADAN2"]) {
    const f = await fac(code);
    for (const productType of products) {
      await prisma.bayCapacity.upsert({ where: { facilityId_productType: { facilityId: f.id, productType } }, update: {}, create: { facilityId: f.id, productType, maxConcurrent: 3 } });
    }
  }
  // Tight demo capacity so RED/AMBER/GREEN are all visible at Lagos
  for (const productType of [ProductType.OIL, ProductType.GRAINS]) {
    await prisma.bayCapacity.update({ where: { facilityId_productType: { facilityId: lagos.id, productType } }, data: { maxConcurrent: 2 } });
  }

  for (const departmentName of ["Production Line 1", "Conveyor System", "Receiving Line (Oil)", "Maintenance"]) {
    await prisma.departmentSitrep.upsert({ where: { departmentName }, update: { status: "OPERATIONAL", reasonCode: null, estimatedResumeAt: null }, create: { departmentName, updatedBy: "seed" } });
  }
}

interface T { plate: string; driver: string; phone: string; sched: Date; checkIn?: Date; eta?: number; lat?: number; lng?: number }

async function makeConsignment(ref: string, supplier: string, tier: SupplierTier, product: ProductType, direction: FlowDirection, facilityId: string, trucks: T[], perTruckKg = 30_000) {
  await prisma.consignment.create({
    data: {
      reference: ref, supplierName: supplier, supplierTier: tier, productType: product, direction,
      totalTrucks: trucks.length, declaredKg: perTruckKg * trucks.length,
      trucks: {
        create: trucks.map((t) => ({
          plateNumber: t.plate, driverName: t.driver, driverPhone: t.phone, supplierTier: tier, productType: product, direction, facilityId,
          scheduledSlotTime: t.sched, checkInAtStagingTime: t.checkIn ?? null,
          status: t.checkIn ? TruckStatus.AT_STAGING : TruckStatus.SCHEDULED,
          etaMinutes: t.eta ?? null, gpsLat: t.lat ?? null, gpsLng: t.lng ?? null, waybillDeclaredKg: perTruckKg,
        })),
      },
    },
  });
}

async function trucks(): Promise<void> {
  const refs = ["SEED-", "SMK-", "HALT-", "DEMO-", "CON-"].map((startsWith) => ({ reference: { startsWith } }));
  await prisma.weighbridgeRecord.deleteMany({ where: { truck: { consignment: { OR: refs } } } });
  await prisma.truckQueueSlot.deleteMany({ where: { consignment: { OR: refs } } });
  await prisma.consignment.deleteMany({ where: { OR: refs } });
  const lagos = await fac("LAGOS");
  const I = FlowDirection.INBOUND;

  // OIL (bay cap 2): 5 at staging -> 2 GREEN, 2 AMBER, 1 RED; + 1 delayed slot-holder
  await makeConsignment("SEED-OIL-C1", "Olam Edible Oils Ltd", SupplierTier.CONTRACT_SUPPLIER, ProductType.OIL, I, lagos.id, [
    { plate: "LSR-421-KJA", driver: "Emeka Obi", phone: "08031110001", sched: mins(-55), checkIn: mins(-50) },
    { plate: "LSR-877-EKY", driver: "Taiwo Alabi", phone: "08031110005", sched: mins(-15), checkIn: mins(-10) },
  ]);
  await makeConsignment("SEED-OIL-S1", "Adewale Spot Traders", SupplierTier.SPOT_SUPPLIER, ProductType.OIL, I, lagos.id, [
    { plate: "OGN-302-AAB", driver: "Musa Ibrahim", phone: "08031110002", sched: mins(-40), checkIn: mins(-35) },
    { plate: "KTU-118-XYZ", driver: "Sule Garba", phone: "08031110004", sched: mins(-25), checkIn: mins(-20) },
    { plate: "LND-640-BDG", driver: "Kehinde Ajayi", phone: "08031110006", sched: mins(-50), eta: 95, lat: 7.3775, lng: 3.947 },
  ]);
  await makeConsignment("SEED-OIL-D1", "Ibadan Depot 1 Transfer", SupplierTier.INTERNAL_DEPOT, ProductType.OIL, I, lagos.id, [
    { plate: "IBD-559-QRS", driver: "Chidi Okeke", phone: "08031110003", sched: mins(-30), checkIn: mins(-25) },
  ]);
  // GRAINS (bay cap 2)
  await makeConsignment("SEED-GR-S1", "Kano Grain Merchants", SupplierTier.SPOT_SUPPLIER, ProductType.GRAINS, I, lagos.id, [
    { plate: "KNO-204-MNP", driver: "Aminu Danjuma", phone: "08031110007", sched: mins(20), eta: 40, lat: 8.0, lng: 4.5 },
  ]);
  await makeConsignment("SEED-GR-C1", "Flour Mills Haulage", SupplierTier.CONTRACT_SUPPLIER, ProductType.GRAINS, I, lagos.id, [
    { plate: "LSD-731-FGH", driver: "Bayo Salami", phone: "08031110008", sched: mins(-20), checkIn: mins(-15) },
  ]);
  await makeConsignment("SEED-GR-D1", "Cross River Farm 3 Transfer", SupplierTier.INTERNAL_DEPOT, ProductType.GRAINS, I, lagos.id, [
    { plate: "CRS-095-WTY", driver: "Effiong Etim", phone: "08031110009", sched: mins(-40), eta: 180, lat: 5.9, lng: 8.3 },
  ]);
  // PKC export consignment (3 trailers, all still scheduled) -> use for the split/diversion demo
  await makeConsignment("SEED-CON-PKC", "PKC Export Buyers Ltd", SupplierTier.CONTRACT_SUPPLIER, ProductType.PKC, FlowDirection.OUTBOUND, lagos.id, [
    { plate: "LSR-910-PKA", driver: "Yusuf Bello", phone: "08031110010", sched: mins(30), eta: 35, lat: 6.7, lng: 3.4 },
    { plate: "LSR-911-PKB", driver: "Femi Coker", phone: "08031110011", sched: mins(45), eta: 50, lat: 6.8, lng: 3.5 },
    { plate: "LSR-912-PKC", driver: "Dayo Martins", phone: "08031110012", sched: mins(60), eta: 70, lat: 6.9, lng: 3.6 },
  ]);

  // Historical tamper-proof tickets (6 completed trucks, 2 flagged for waybill variance)
  const deltas = [0, 40, -60, 420, 0, 900];
  await prisma.consignment.create({ data: { reference: "SEED-HIST", supplierName: "Historical Deliveries", supplierTier: SupplierTier.CONTRACT_SUPPLIER, productType: ProductType.OIL, totalTrucks: 6, declaredKg: 180_000 } });
  const hist = await prisma.consignment.findUniqueOrThrow({ where: { reference: "SEED-HIST" } });
  for (let i = 0; i < deltas.length; i++) {
    const net = 30_000 + deltas[i]!;
    const tare = 14_500 + i * 150;
    const variance = (Math.abs(net - 30_000) / 30_000) * 100;
    const flagged = variance > 0.5;
    const day = new Date(Date.now() - (i + 1) * 86_400_000);
    const truck = await prisma.truckQueueSlot.create({
      data: { plateNumber: `HST-00${i}-LOS`, driverName: "Historical Driver", driverPhone: "08000000000", supplierTier: SupplierTier.CONTRACT_SUPPLIER, productType: ProductType.OIL, consignmentId: hist.id, facilityId: lagos.id, scheduledSlotTime: day, checkInAtStagingTime: day, status: TruckStatus.COMPLETED, signalState: SignalState.GREEN, waybillDeclaredKg: 30_000 },
    });
    const common = { ticketNumber: `WB-SEED-00${i + 1}`, truckSlotId: truck.id, waybillDeclaredKg: 30_000, netWeightKg: net, variancePercent: variance, isFlagged: flagged, deviceId: "WB-LAGOS-01", snapshotUrl: "snapshot://seed" };
    await prisma.weighbridgeRecord.create({ data: { ...common, passSequence: PassSequence.FIRST_PASS, passType: PassType.GROSS, weightKg: tare + net, hmacSignature: `seed-${i}-1`, capturedAt: day } });
    await prisma.weighbridgeRecord.create({ data: { ...common, passSequence: PassSequence.SECOND_PASS, passType: PassType.TARE, weightKg: tare, hmacSignature: `seed-${i}-2`, capturedAt: new Date(day.getTime() + 25 * 60_000) } });
  }
}

async function visitors(): Promise<void> {
  const lagos = await fac("LAGOS");
  await prisma.checkpointScan.deleteMany({ where: { slot: { bookingRef: { startsWith: "SEED-" } } } });
  await prisma.visitSlot.deleteMany({ where: { bookingRef: { startsWith: "SEED-" } } });

  const repeat = [
    { key: "emeka", name: "Emeka Nwosu", nin: "10000000001", company: "Nwosu Electricals", host: "Mrs Bello", zones: ["LAGOS-WH"] },
    { key: "funke", name: "Funke Adeyemi", nin: "10000000002", company: "Adeyemi Catering", host: "Mr Okafor", zones: ["LAGOS-WH"] },
    { key: "ibrahim", name: "Ibrahim Sani", nin: "10000000003", company: "Sani Logistics", host: "Mrs Bello", zones: [] },
    { key: "ngozi", name: "Ngozi Eze", nin: "10000000004", company: "Eze Pest Control", host: "Mr Danjuma", zones: ["LAGOS-WH", "LAGOS-PROD"] },
    { key: "tunde", name: "Tunde Bakare", nin: "10000000005", company: "Bakare HVAC", host: "Engr Lawal", zones: ["LAGOS-PROD"] },
  ];
  for (const v of repeat) {
    const identity = await prisma.visitorIdentity.upsert({
      where: { ninHash: hashNin(v.nin) },
      update: { fullName: v.name, company: v.company },
      create: { fullName: v.name, phone: "0803" + v.nin.slice(-7), company: v.company, ninHash: hashNin(v.nin) },
    });
    await enrollEmbedding(identity.id, `demo:${v.key}`);
    const overstay = v.key === "tunde";
    const slot = await prisma.visitSlot.create({
      data: {
        bookingRef: `SEED-${v.key.toUpperCase()}`, visitorId: identity.id, facilityId: lagos.id, hostStaffId: "STF-" + v.key, hostName: v.host,
        purpose: "Scheduled contractor works", allowedZones: v.zones, slotTime: mins(-90), approvalToken: randomToken(),
        status: overstay ? VisitStatus.CHECKED_IN : VisitStatus.APPROVED, approvedAt: mins(-120), passExpiresAt: overstay ? mins(-30) : null,
      },
    });
    if (overstay) {
      const gate = await prisma.zone.findUniqueOrThrow({ where: { code: "LAGOS-GATE" } });
      await prisma.checkpointScan.create({ data: { visitorId: identity.id, slotId: slot.id, zoneId: gate.id, direction: ScanDirection.ENTRY, result: ScanResult.GRANTED, similarity: 0.97, latencyMs: 640, scannedAt: mins(-510) } });
    }
  }
  const walkIns = [
    { name: "Bola Ojo", nin: "10000000006", company: "Ojo Fabrication", host: "Mr Okafor" },
    { name: "Hauwa Lawal", nin: "10000000007", company: "Lawal Stationery", host: "Mrs Bello" },
    { name: "Segun Adebayo", nin: "10000000008", company: "Adebayo Plumbing", host: "Engr Lawal" },
  ];
  for (const [i, v] of walkIns.entries()) {
    const identity = await prisma.visitorIdentity.upsert({
      where: { ninHash: hashNin(v.nin) },
      update: { fullName: v.name },
      create: { fullName: v.name, phone: "0805" + v.nin.slice(-7), company: v.company, ninHash: hashNin(v.nin) },
    });
    await prisma.visitSlot.create({
      data: { bookingRef: `SEED-WALKIN${i + 1}`, visitorId: identity.id, facilityId: lagos.id, hostStaffId: "STF-w" + i, hostName: v.host, purpose: "Walk-in site visit", allowedZones: ["LAGOS-WH"], slotTime: new Date(), approvalToken: randomToken(), isWalkIn: true, status: VisitStatus.PENDING_APPROVAL },
    });
  }
}

async function guards(): Promise<void> {
  const postNames = ["MAIN-GATE", "WEIGHBRIDGE", "WAREHOUSE-A", "WAREHOUSE-B", "PERIM-N1", "PERIM-N2", "PERIM-S1", "PERIM-E1", "PERIM-W1", "PRODUCTION", "LOADING-BAY", "STAGING-ANNEX"];
  const posts: DutyPost[] = [];
  for (const [i, n] of postNames.entries()) {
    const code = `P-${n}`;
    posts.push(
      await prisma.dutyPost.upsert({
        where: { code }, 
        update: {},
        create: { code, name: n.replace(/-/g, " "), facilityCode: "LAGOS", lat: 6.6018 + (i % 4) * 0.0006, lng: 3.3515 + Math.floor(i / 4) * 0.0006, radiusM: 50, nfcTagId: `NFC-${code}` },
      })
    );
  }
  await prisma.guardShiftLog.deleteMany({ where: { guard: { OR: [{ guardCode: { startsWith: "SG-" } }, { guardCode: { startsWith: "SS-" } }] } } });

  const first = ["Adebayo", "Chukwu", "Ibrahim", "Musa", "Emeka", "Segun", "Yusuf", "Tunde", "Bright", "Ahmed", "Chidi", "Kunle", "Sani", "Obinna", "Femi", "Ayo", "Danladi", "Uche", "Bashir", "Lekan"];
  const last = ["Okoro", "Balogun", "Abubakar", "Nwankwo", "Ogunleye", "Lawal", "Eze", "Adeyemi", "Yakubu", "Okafor", "Salami", "Ojo", "Garba", "Nnamdi", "Bello", "Ajayi", "Usman", "Odum", "Akande", "Idris"];
  const vendors = [
    { vendor: "SafeGuard Nigeria Ltd", prefix: "SG", count: 114 },
    { vendor: "Sentinel Shield Services", prefix: "SS", count: 38 },
  ];
  for (const v of vendors) {
    const batch = Array.from({ length: v.count }, (_, k) => k + 1);
    for (let c = 0; c < batch.length; c += 20) {
      await Promise.all(
        batch.slice(c, c + 20).map(async (n) => {
          const guardCode = `${v.prefix}-${String(n).padStart(3, "0")}`;
          const post = posts[(n - 1) % posts.length]!;
          const guard = await prisma.securityGuard.upsert({
            where: { guardCode },
            update: { assignedPostId: post.id },
            create: { guardCode, fullName: `${first[(n * 3) % 20]} ${last[(n * 7) % 20]}`, vendorName: v.vendor, biometricTemplateHash: hashTemplate(`bio-${guardCode}`), assignedPostId: post.id },
          });
          const stale = v.prefix === "SG" && n > v.count - 3; // last 3 SafeGuard guards missed their check-in
          await prisma.guardShiftLog.create({
            data: {
              guardId: guard.id, clockIn: mins(-240), shiftDate: toDay(),
              postCheckIns: [{ at: mins(stale ? -25 : -4).toISOString(), postCode: post.code, method: "NFC" }],
            },
          });
        })
      );
    }
  }
  await setBilling("SafeGuard Nigeria Ltd", 200, 15_000);
  await setBilling("Sentinel Shield Services", 40, 15_000);

  if ((await prisma.perimeterFenceEvent.count()) === 0) {
    const old = [
      { sectorCode: "LAGOS-PERIM-S", sensorType: SensorType.VIBRATION, severity: 3, ageH: 30 },
      { sectorCode: "LAGOS-PERIM-W", sensorType: SensorType.TAUT_WIRE, severity: 4, ageH: 52 },
      { sectorCode: "LAGOS-PERIM-N", sensorType: SensorType.FENCE_TRIPPING, severity: 5, ageH: 75 },
    ];
    for (const e of old) {
      await prisma.perimeterFenceEvent.create({ data: { sectorCode: e.sectorCode, sensorType: e.sensorType, severity: e.severity, ptzCameraPreset: `PRESET-${e.sectorCode}`, status: AlertStatus.RESOLVED, detectedAt: new Date(Date.now() - e.ageH * 3_600_000), resolvedAt: new Date(Date.now() - (e.ageH - 1) * 3_600_000) } });
    }
  }
}

async function users(): Promise<void> {
  const list: [string, string, UserRole][] = [
    ["md@iilpsp.demo", "Managing Director", UserRole.MD],
    ["cso@iilpsp.demo", "Chief Security Officer", UserRole.CSO],
    ["supply@iilpsp.demo", "Supply Chain Manager", UserRole.SUPPLY_CHAIN_MANAGER],
    ["supervisor@iilpsp.demo", "Production Supervisor", UserRole.PRODUCTION_SUPERVISOR],
    ["gate@iilpsp.demo", "Gate Security", UserRole.GATE_SECURITY],
    ["yard@iilpsp.demo", "Yard Marshal", UserRole.YARD_MARSHAL],
    ["admin@iilpsp.demo", "System Admin", UserRole.ADMIN],
  ];
  for (const [email, fullName, role] of list) {
    await prisma.user.upsert({
      where: { email },
      update: { passwordHash: hashPassword("Demo@12345"), fullName, role },
      create: { email, fullName, role, passwordHash: hashPassword("Demo@12345") },
    });
  }
}

export async function runSeed(): Promise<string> {
  await baseData();
  await users();
  await trucks();
  await visitors();
  await guards();
  const changes = await recomputeQueue();
  const q = await prisma.truckQueueSlot.groupBy({ by: ["signalState"], where: { status: { notIn: ["COMPLETED", "DIVERTED"] } }, _count: true });
  const summary = `Seed complete. Live queue by signal: ${q.map((x) => `${x.signalState}=${x._count}`).join(", ")} (${changes.length} signal changes)`;
  console.log(summary);
  return summary;
}
