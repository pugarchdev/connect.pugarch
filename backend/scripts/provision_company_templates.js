const path = require('path');
const dotenv = require('dotenv');
const mongoose = require('mongoose');

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const { provisionDefaultTemplatesForCompany } = require('../dist/services/whatsappTemplateProvisionService');

function parseArgs(argv) {
  const args = {
    companyId: '',
    language: 'en',
    includeOtp: false,
    includeMedia: true,
    dryRun: false,
    dashboardUrl: undefined
  };

  for (const arg of argv.slice(2)) {
    if (arg.startsWith('--companyId=')) args.companyId = arg.split('=')[1];
    else if (arg.startsWith('--language=')) args.language = arg.split('=')[1];
    else if (arg === '--includeOtp') args.includeOtp = true;
    else if (arg === '--noMedia') args.includeMedia = false;
    else if (arg === '--dryRun') args.dryRun = true;
    else if (arg.startsWith('--dashboardUrl=')) args.dashboardUrl = arg.split('=')[1];
  }

  return args;
}

async function main() {
  const args = parseArgs(process.argv);
  if (!args.companyId) {
    console.error('Usage: node scripts/provision_company_templates.js --companyId=<CMP...|ObjectId> [--language=en] [--includeOtp] [--noMedia] [--dryRun] [--dashboardUrl=https://...]');
    process.exit(1);
  }

  const mongoUri = process.env.MONGODB_URI;
  if (!mongoUri) {
    throw new Error('MONGODB_URI is not set in backend/.env');
  }

  await mongoose.connect(mongoUri);
  try {
    const result = await provisionDefaultTemplatesForCompany(args.companyId, {
      language: args.language,
      includeOtp: args.includeOtp,
      includeMedia: args.includeMedia,
      dryRun: args.dryRun,
      dashboardUrl: args.dashboardUrl
    });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error('Provisioning failed:', err.message);
  process.exit(1);
});
