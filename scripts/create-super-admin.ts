/**
 * NEXELVORIA ACADEMY — Secure Super Admin Bootstrap CLI
 *
 * Usage:
 *   npm run setup:super-admin
 *
 * Interactive mode: prompts operator for target confirmation and credentials.
 * Non-interactive mode (CI/scripts): accepts environment variables:
 *   SUPER_ADMIN_CONFIRM=YES
 *   SUPER_ADMIN_NAME="Super Administrator"
 *   SUPER_ADMIN_EMAIL="superadmin@nexelvoria.com"
 *   SUPER_ADMIN_MOBILE="9876543210"
 *   SUPER_ADMIN_PASSWORD="YourSecurePassword123!"
 *   SUPER_ADMIN_EMP_CODE="SUPER-001" (optional)
 *
 * STRICT SECURITY INVARIANTS:
 * - Exactly ONE Super Admin allowed across the entire platform.
 * - Confirms target environment explicitly before proceeding.
 * - Password input is masked interactively or passed via ephemeral env var.
 * - Never logs or prints plaintext passwords, password hashes, or DB connection credentials.
 * - All DB operations (User + Role + AdminProfile + AuditLog) run in ONE atomic transaction with rollback.
 * - Cleanly closes the SQL Server connection pool on exit.
 */
import readline from "node:readline";
import {
  describeSqlServerConfig,
  isSqlServerConfigured,
  loadSqlServerConfig,
  SqlServerConfigError,
} from "../src/config/sqlserver";
import { closeSqlServerPool, getSqlServerPool } from "../src/db/sqlserver.pool";
import {
  InvalidSuperAdminInputError,
  provisionSuperAdmin,
  RoleInactiveError,
  RoleNotSeededError,
  SqlServerSuperAdminProvisioningDb,
  SuperAdminAlreadyExistsError,
} from "../src/modules/admin/super-admin-provisioning.service";
import { DuplicateRecordError } from "../src/repositories/repository.errors";

const createReadlineInterface = () =>
  readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

const askQuestion = (rl: readline.Interface, promptText: string): Promise<string> =>
  new Promise((resolve) => {
    rl.question(promptText, (answer) => {
      resolve(answer.trim());
    });
  });

const askHiddenPassword = (promptText: string): Promise<string> =>
  new Promise((resolve) => {
    if (!process.stdin.isTTY) {
      // Non-interactive / piped fallback
      const rl = createReadlineInterface();
      rl.question(promptText, (ans) => {
        rl.close();
        resolve(ans.trim());
      });
      return;
    }

    process.stdout.write(promptText);
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");

    let password = "";
    const onData = (data: Buffer | string) => {
      const ch = data.toString();
      if (ch === "\n" || ch === "\r" || ch === "\u0004") {
        stdin.setRawMode(wasRaw);
        stdin.pause();
        stdin.removeListener("data", onData);
        process.stdout.write("\n");
        resolve(password);
      } else if (ch === "\u0003") {
        // Ctrl+C
        process.stdout.write("\nOperation cancelled by operator.\n");
        process.exit(1);
      } else if (ch === "\u007f" || ch === "\b") {
        if (password.length > 0) {
          password = password.slice(0, -1);
          process.stdout.write("\b \b");
        }
      } else {
        password += ch;
        process.stdout.write("*");
      }
    };
    stdin.on("data", onData);
  });

export const runSuperAdminBootstrap = async (): Promise<number> => {
  console.log("==================================================================");
  console.log("   NEXELVORIA ACADEMY — INITIAL SUPER ADMIN PROVISIONING TOOL     ");
  console.log("==================================================================");

  // 1. Verify SQL Server configuration
  if (!isSqlServerConfigured()) {
    console.error("\n[ERROR] SQL Server is NOT CONFIGURED in environment (.env).");
    console.error("Please configure SQLSERVER_HOST, SQLSERVER_DATABASE, etc. before running.\n");
    return 2;
  }

  let config;
  try {
    config = loadSqlServerConfig();
  } catch (err) {
    console.error("\n[ERROR] SQL Server configuration is invalid:", err instanceof SqlServerConfigError ? err.message : err);
    return 2;
  }

  // 2. Display safe target environment details
  console.log("\nTarget SQL Server Environment:");
  const safeDesc = describeSqlServerConfig(config);
  for (const [key, val] of Object.entries(safeDesc)) {
    console.log(`  ${key.padEnd(25)}: ${val}`);
  }
  console.log("");

  const autoConfirm =
    process.env["SUPER_ADMIN_CONFIRM"]?.trim().toUpperCase() === "YES" ||
    process.argv.includes("--yes") ||
    process.argv.includes("-y");

  const rl = createReadlineInterface();

  try {
    // 3. Explicit operator confirmation
    if (!autoConfirm) {
      console.log("WARNING: This will provision the platform-level root Super Admin account.");
      const confirmation = await askQuestion(
        rl,
        "Type YES to confirm provisioning on the target database: ",
      );
      if (confirmation !== "YES") {
        console.log("\n[ABORTED] Provisioning cancelled by operator.\n");
        rl.close();
        return 1;
      }
    } else {
      console.log("[INFO] Target database confirmation verified via environment/flags.");
    }

    // 4. Gather Super Admin account details
    const name =
      process.env["SUPER_ADMIN_NAME"]?.trim() ||
      (await askQuestion(rl, "\nEnter Super Admin Full Name (e.g. Super Administrator): "));
    if (!name) {
      console.error("\n[ERROR] Super Admin name cannot be empty.");
      rl.close();
      return 1;
    }

    const email =
      process.env["SUPER_ADMIN_EMAIL"]?.trim() ||
      (await askQuestion(rl, "Enter Super Admin Email: "));
    if (!email) {
      console.error("\n[ERROR] Super Admin email cannot be empty.");
      rl.close();
      return 1;
    }

    const mobile =
      process.env["SUPER_ADMIN_MOBILE"]?.trim() ||
      (await askQuestion(rl, "Enter Super Admin Mobile Number (10 digits): "));
    if (!mobile) {
      console.error("\n[ERROR] Super Admin mobile number cannot be empty.");
      rl.close();
      return 1;
    }

    const employeeCode =
      process.env["SUPER_ADMIN_EMP_CODE"]?.trim() ||
      (await askQuestion(rl, "Enter Employee Code (optional, default SUPER-001): ")) ||
      "SUPER-001";

    // 5. Gather and verify password securely
    let password = process.env["SUPER_ADMIN_PASSWORD"]?.trim();
    if (password) {
      // Remove sensitive env var from process.env immediately
      delete process.env["SUPER_ADMIN_PASSWORD"];
    } else {
      password = await askHiddenPassword("Enter Super Admin Password (min 8 chars, uppercase, lowercase, digit, symbol): ");
      const confirmPassword = await askHiddenPassword("Confirm Super Admin Password: ");
      if (password !== confirmPassword) {
        console.error("\n[ERROR] Passwords do not match. Provisioning aborted.\n");
        rl.close();
        return 1;
      }
    }

    rl.close();

    console.log("\n[INFO] Validating security policies and database constraints...");

    // 6. Execute provisioning using isolated storage implementation
    const pool = await getSqlServerPool(config);
    const db = new SqlServerSuperAdminProvisioningDb(pool);

    const result = await provisionSuperAdmin(db, {
      name,
      email,
      mobile,
      password,
      employeeCode,
    });

    console.log("\n==================================================================");
    console.log("   SUPER ADMIN ACCOUNT SUCCESSFULLY PROVISIONED!                  ");
    console.log("==================================================================");
    console.log(`  User ID         : ${result.userId}`);
    console.log(`  Public User ID  : ${result.publicUserId}`);
    console.log(`  Email           : ${result.email}`);
    console.log(`  Role            : ${result.role}`);
    console.log(`  Admin Level     : super_admin`);
    console.log(`  Employee Code   : ${result.employeeCode}`);
    console.log(`  Audit Log ID    : ${result.auditLogId}`);
    console.log(`  Status          : active`);
    console.log(`  Email Verified  : true`);
    console.log("==================================================================");
    console.log("  NOTE: Exactly one Super Admin is permitted across the platform.");
    console.log("  Future provisioning attempts will be strictly rejected.\n");

    return 0;
  } catch (err) {
    console.error("\n[PROVISIONING FAILED]");
    if (err instanceof SuperAdminAlreadyExistsError) {
      console.error(`  Conflict : ${err.message}`);
    } else if (err instanceof RoleNotSeededError) {
      console.error(`  Role Missing : ${err.message}`);
    } else if (err instanceof RoleInactiveError) {
      console.error(`  Role Inactive : ${err.message}`);
    } else if (err instanceof DuplicateRecordError) {
      console.error(`  Duplicate : ${err.message}`);
    } else if (err instanceof InvalidSuperAdminInputError) {
      console.error(`  Validation : ${err.message}`);
      if (err.issues) {
        err.issues.forEach((i) => console.error(`    - [${i.field}] ${i.message}`));
      }
    } else {
      console.error(`  Error : ${err instanceof Error ? err.message : String(err)}`);
    }
    console.error("  All database operations have been rolled back cleanly.\n");
    return 1;
  } finally {
    try {
      await closeSqlServerPool();
    } catch {
      // Ignore clean pool close errors
    }
  }
};

// Execute if run directly from CLI
if (require.main === module || process.argv[1]?.endsWith("create-super-admin.ts")) {
  runSuperAdminBootstrap()
    .then((code) => {
      process.exit(code);
    })
    .catch((err) => {
      console.error("[FATAL] Unexpected bootstrap failure:", err);
      process.exit(1);
    });
}
