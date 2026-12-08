import "dotenv/config";
import { prisma } from "../src/config/infra";
import { runSeed } from "../src/services/demoSeed";

runSeed()
  .then(() => prisma.$disconnect().then(() => process.exit(0)))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
