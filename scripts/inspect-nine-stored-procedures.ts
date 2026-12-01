import { getSqlServerPool, closeSqlServerPool } from "../src/db/sqlserver.pool";

const TARGET_PROCEDURES = [
  "USP_NXA_Register_Student",
  "USP_NXA_Get_Pending_Students",
  "USP_NXA_Admin_Approve_Student",
  "USP_NXA_Update_Student_Status",
  "USP_NXA_Refresh_Session",
  "USP_NXA_Create_Teacher",
  "USP_NXA_Create_Course",
  "USP_NXA_Create_Batch",
  "USP_NXA_Assign_Teacher",
];

async function inspectStoredProcedures() {
  console.log("Connecting to SQL Server with strictly read-only metadata inspection...");
  const pool = await getSqlServerPool();

  try {
    console.log("\n=== 1. STORED PROCEDURE EXISTENCE & OBJECT METADATA ===");
    const procListQuery = await pool.request().query(`
      SELECT
        p.object_id,
        s.name AS schema_name,
        p.name AS procedure_name,
        p.create_date,
        p.modify_date
      FROM sys.procedures p
      JOIN sys.schemas s ON p.schema_id = s.schema_id
      WHERE p.name IN ('${TARGET_PROCEDURES.join("','")}')
      ORDER BY p.name;
    `);
    console.log("Found procedures count:", procListQuery.recordset.length);
    console.table(procListQuery.recordset);

    console.log("\n=== 2. DETAILED PARAMETERS (SYS.PARAMETERS & SYS.TYPES) ===");
    const paramsQuery = await pool.request().query(`
      SELECT
        p.name AS procedure_name,
        pm.parameter_id,
        pm.name AS parameter_name,
        t.name AS data_type,
        pm.max_length,
        pm.precision,
        pm.scale,
        pm.is_output,
        pm.has_default_value,
        pm.default_value
      FROM sys.parameters pm
      JOIN sys.procedures p ON pm.object_id = p.object_id
      JOIN sys.types t ON pm.user_type_id = t.user_type_id
      WHERE p.name IN ('${TARGET_PROCEDURES.join("','")}')
      ORDER BY p.name, pm.parameter_id;
    `);
    console.log("Total parameters found:", paramsQuery.recordset.length);

    console.log("\n=== 3. CHECK EXECUTE PERMISSIONS ===");
    for (const proc of TARGET_PROCEDURES) {
      try {
        const permQuery = await pool.request().query(`
          SELECT permission_name, state_desc
          FROM sys.fn_my_permissions('dbo.${proc}', 'OBJECT')
          WHERE permission_name = 'EXECUTE';
        `);
        console.log(`Permission for dbo.${proc}:`, permQuery.recordset);
      } catch (err: any) {
        console.log(`Permission check error for ${proc}:`, err.message);
      }
    }

    console.log("\n=== 4. STORED PROCEDURE SQL DEFINITIONS (OBJECT_DEFINITION) ===");
    const defQuery = await pool.request().query(`
      SELECT
        p.name AS procedure_name,
        OBJECT_DEFINITION(p.object_id) AS procedure_definition
      FROM sys.procedures p
      WHERE p.name IN ('${TARGET_PROCEDURES.join("','")}')
      ORDER BY p.name;
    `);

    const definitions: Record<string, string | null> = {};
    for (const row of defQuery.recordset) {
      definitions[row.procedure_name] = row.procedure_definition;
      console.log(`\n---------------------------------------------------------`);
      console.log(`PROCEDURE: ${row.procedure_name}`);
      console.log(`DEFINITION LENGTH: ${row.procedure_definition ? row.procedure_definition.length : "NULL/HIDDEN"}`);
      if (row.procedure_definition) {
        console.log(row.procedure_definition.slice(0, 500) + (row.procedure_definition.length > 500 ? "\n...[truncated preview]..." : ""));
      }
    }

    // Save full inspection to scripts/nine-procs-definitions.json for precise analysis
    const fs = await import("fs/promises");
    await fs.writeFile(
      "./scripts/nine-procs-definitions.json",
      JSON.stringify(
        {
          procedures: procListQuery.recordset,
          parameters: paramsQuery.recordset,
          definitions,
        },
        null,
        2
      )
    );
    console.log("\nSaved definitions and parameters to scripts/nine-procs-definitions.json");

  } finally {
    await closeSqlServerPool();
    console.log("Closed SQL Server pool safely.");
  }
}

inspectStoredProcedures().catch((err) => {
  console.error("Audit error:", err);
  process.exit(1);
});
