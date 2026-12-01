import { getSqlServerPool, closeSqlServerPool } from "../src/db/sqlserver.pool";

async function audit() {
  const pool = await getSqlServerPool();

  console.log("=== 1. TARGET TABLES EXISTENCE ===");
  const tables = await pool.request().query(`
    SELECT TABLE_SCHEMA, TABLE_NAME
    FROM INFORMATION_SCHEMA.TABLES
    WHERE TABLE_NAME IN ('NXA_Users', 'NXA_Roles', 'NXA_UserRoles', 'NXA_AdminProfiles', 'NXA_AuditLogs', 'NXA_Institutes')
    ORDER BY TABLE_NAME
  `);
  console.log(JSON.stringify(tables.recordset, null, 2));

  console.log("=== 2. TABLE COLUMNS ===");
  const cols = await pool.request().query(`
    SELECT
      c.TABLE_NAME, c.COLUMN_NAME, c.DATA_TYPE, c.CHARACTER_MAXIMUM_LENGTH,
      c.IS_NULLABLE, c.COLUMN_DEFAULT,
      COLUMNPROPERTY(OBJECT_ID(c.TABLE_SCHEMA + '.' + c.TABLE_NAME), c.COLUMN_NAME, 'IsIdentity') as IsIdentity
    FROM INFORMATION_SCHEMA.COLUMNS c
    WHERE c.TABLE_NAME IN ('NXA_Users', 'NXA_Roles', 'NXA_UserRoles', 'NXA_AdminProfiles', 'NXA_AuditLogs')
    ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION
  `);
  console.log(JSON.stringify(cols.recordset, null, 2));

  console.log("=== 3. ALL ROWS IN dbo.NXA_Roles ===");
  const roles = await pool.request().query(`
    SELECT *
    FROM dbo.NXA_Roles
    ORDER BY RoleId
  `);
  console.log(JSON.stringify(roles.recordset, null, 2));

  console.log("=== 4. CHECK CONSTRAINTS ===");
  const checks = await pool.request().query(`
    SELECT
      cc.name AS constraint_name,
      t.name AS table_name,
      cc.definition
    FROM sys.check_constraints cc
    JOIN sys.tables t ON cc.parent_object_id = t.object_id
    WHERE t.name IN ('NXA_Users', 'NXA_Roles', 'NXA_UserRoles', 'NXA_AdminProfiles', 'NXA_AuditLogs')
  `);
  console.log(JSON.stringify(checks.recordset, null, 2));

  console.log("=== 5. FOREIGN KEYS ===");
  const fks = await pool.request().query(`
    SELECT
      fk.name AS fk_name,
      tp.name AS parent_table,
      cp.name AS parent_column,
      tr.name AS referenced_table,
      cr.name AS referenced_column
    FROM sys.foreign_keys fk
    JOIN sys.tables tp ON fk.parent_object_id = tp.object_id
    JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
    JOIN sys.columns cp ON fkc.parent_object_id = cp.object_id AND fkc.parent_column_id = cp.column_id
    JOIN sys.tables tr ON fk.referenced_object_id = tr.object_id
    JOIN sys.columns cr ON fkc.referenced_object_id = cr.object_id AND fkc.referenced_column_id = cr.column_id
    WHERE tp.name IN ('NXA_Users', 'NXA_Roles', 'NXA_UserRoles', 'NXA_AdminProfiles', 'NXA_AuditLogs')
    ORDER BY tp.name, fk.name
  `);
  console.log(JSON.stringify(fks.recordset, null, 2));

  console.log("=== 6. UNIQUE CONSTRAINTS / INDEXES ===");
  const indexes = await pool.request().query(`
    SELECT
      t.name AS table_name,
      i.name AS index_name,
      i.is_unique,
      i.is_primary_key,
      c.name AS column_name
    FROM sys.indexes i
    JOIN sys.tables t ON i.object_id = t.object_id
    JOIN sys.index_columns ic ON i.object_id = ic.object_id AND i.index_id = ic.index_id
    JOIN sys.columns c ON ic.object_id = c.object_id AND ic.column_id = c.column_id
    WHERE t.name IN ('NXA_Users', 'NXA_Roles', 'NXA_UserRoles', 'NXA_AdminProfiles', 'NXA_AuditLogs')
    ORDER BY t.name, i.name, ic.key_ordinal
  `);
  console.log(JSON.stringify(indexes.recordset, null, 2));

  console.log("=== 7. SUPER ADMIN USER COUNT ===");
  const superAdminCount = await pool.request().query(`
    SELECT COUNT(*) as SuperAdminCount
    FROM dbo.NXA_Users u
    JOIN dbo.NXA_UserRoles ur ON u.UserId = ur.UserId
    JOIN dbo.NXA_Roles r ON ur.RoleId = r.RoleId
    WHERE LOWER(r.RoleCode) = 'super_admin'
  `);
  console.log("Super Admin count:", superAdminCount.recordset[0]);

  await closeSqlServerPool();
}

audit().catch(console.error);
