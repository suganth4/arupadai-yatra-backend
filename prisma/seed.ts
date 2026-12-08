import 'dotenv/config';
import type { PrismaClient } from '../src/generated/prisma/client.ts';
import { createDatabase } from '../src/config/database.ts';
import { pathToFileURL } from 'node:url';

const temples = [
  ['THIRUPARANKUNDRAM', 'Thiruparankundram', 'திருப்பரங்குன்றம்', 'Madurai'],
  ['THIRUCHENDUR', 'Thiruchendur', 'திருச்செந்தூர்', 'Thoothukudi'],
  ['PALANI', 'Palani', 'பழனி', 'Dindigul'],
  ['SWAMIMALAI', 'Swamimalai', 'சுவாமிமலை', 'Thanjavur'],
  ['THIRUTTANI', 'Thiruttani', 'திருத்தணி', 'Tiruvallur'],
  ['PAZHAMUDIRCHOLAI', 'Pazhamudircholai', 'பழமுதிர்ச்சோலை', 'Madurai'],
] as const;

const categories = [
  ['VEHICLE_RENT', 'Vehicle rent', true],
  ['FUEL', 'Petrol / Diesel', true],
  ['PARKING', 'Parking', true],
  ['TOLL', 'Toll gate', true],
  ['FOOD', 'Food', false],
  ['SNACKS', 'Tea & snacks', false],
  ['ACCOMMODATION', 'Accommodation', false],
  ['DARSHAN', 'Darshan tickets', false],
  ['POOJA', 'Pooja items', false],
  ['DONATION', 'Donation', false],
  ['DRIVER', 'Driver allowance', true],
  ['VEHICLE_REPAIR', 'Vehicle repair', true],
  ['MEDICAL', 'Medical', false],
  ['PRASADAM', 'Prasadam', false],
  ['OTHER', 'Others', false],
] as const;

export async function seed(db: PrismaClient) {
  await db.$transaction([
    db.temple.createMany({
      data: temples.map(([code, name, tamilName, district], index) => ({
        code,
        name,
        tamilName,
        district,
        sortOrder: index + 1,
      })),
      skipDuplicates: true,
    }),
    db.expenseCategory.createMany({
      data: categories.map(([code, name, isVehicleExpense], index) => ({
        code,
        name,
        isVehicleExpense,
        sortOrder: index + 1,
      })),
      skipDuplicates: true,
    }),
  ]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const db = createDatabase(url);
  try {
    await seed(db);
    console.log('Temple and expense category seed completed');
  } finally {
    await db.$disconnect();
  }
}
