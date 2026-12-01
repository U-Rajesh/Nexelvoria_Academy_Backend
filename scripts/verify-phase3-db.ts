import { getSqlServerPool, closeSqlServerPool } from "../src/db/sqlserver.pool";

async function verify() {
  console.log("Connecting to SQL Server...");
  const pool = await getSqlServerPool();

  try {
    console.log("\n=== 1. SUPER ADMIN ACCOUNTS IN DATABASE ===");
    const superAdminQuery = await pool.request().query(`
      SELECT
        u.UserId,
        u.PublicUserId,
        u.FullName,
        u.Email,
        u.MobileNumber,
        u.AccountStatus,
        u.EmailVerified,
        r.RoleId,
        r.RoleCode,
        ap.AdminLevel,
        ap.InstituteId,
        ap.EmployeeCode,
        u.CreatedAt
      FROM dbo.NXA_Users u
      JOIN dbo.NXA_UserRoles ur ON u.UserId = ur.UserId
      JOIN dbo.NXA_Roles r ON ur.RoleId = r.RoleId
      LEFT JOIN dbo.NXA_AdminProfiles ap ON u.UserId = ap.UserId
      WHERE r.RoleCode = 'super_admin' OR LOWER(r.RoleCode) LIKE '%super%'
    `);
    console.log(JSON.stringify(superAdminQuery.recordset, null, 2));
    console.log(`Count of Super Admins: ${superAdminQuery.recordset.length}`);

    console.log("\n=== 2. ALL ROLES IN dbo.NXA_Roles ===");
    const rolesQuery = await pool.request().query(`
      SELECT RoleId, RoleCode, RoleName, Description, IsSystemRole, IsActive
      FROM dbo.NXA_Roles
      ORDER BY RoleId
    `);
    console.log(JSON.stringify(rolesQuery.recordset, null, 2));

    console.log("\n=== 3. INSTITUTES IN dbo.NXA_Institutes ===");
    const institutesQuery = await pool.request().query(`
      SELECT InstituteId, InstituteCode, InstituteName, IsActive, CreatedAt
      FROM dbo.NXA_Institutes
      ORDER BY InstituteId
    `);
    console.log(JSON.stringify(institutesQuery.recordset, null, 2));

    console.log("\n=== 4. EXISTING NORMAL ADMIN ACCOUNTS ===");
    const normalAdminQuery = await pool.request().query(`
      SELECT
        u.UserId,
        u.PublicUserId,
        u.FullName,
        u.Email,
        u.MobileNumber,
        u.AccountStatus,
        r.RoleCode,
        ap.AdminLevel,
        ap.InstituteId,
        ap.EmployeeCode
      FROM dbo.NXA_Users u
      JOIN dbo.NXA_UserRoles ur ON u.UserId = ur.UserId
      JOIN dbo.NXA_Roles r ON ur.RoleId = r.RoleId
      LEFT JOIN dbo.NXA_AdminProfiles ap ON u.UserId = ap.UserId
      WHERE r.RoleCode = 'admin' OR LOWER(r.RoleCode) = 'admin'
    `);
    console.log(JSON.stringify(normalAdminQuery.recordset, null, 2));
    console.log(`Count of Normal Admins: ${normalAdminQuery.recordset.length}`);

    console.log("\n=== 5. ROLE-PERMISSION MAPPINGS FOR ADMIN & SUPER ADMIN ===");
    const rolePermissionsQuery = await pool.request().query(`
      SELECT
        r.RoleId,
        r.RoleCode,
        COUNT(rp.PermissionId) AS PermissionCount
      FROM dbo.NXA_Roles r
      LEFT JOIN dbo.NXA_RolePermissions rp ON r.RoleId = rp.RoleId
      GROUP BY r.RoleId, r.RoleCode
      ORDER BY r.RoleId
    `);
    console.log(JSON.stringify(rolePermissionsQuery.recordset, null, 2));

    console.log("\n=== 6. ADMIN ROLE PERMISSION SAMPLES ===");
    const adminPermissionsQuery = await pool.request().query(`
      SELECT TOP 20
        p.PermissionId,
        p.PermissionCode,
        p.ModuleCode,
        p.PermissionName
      FROM dbo.NXA_RolePermissions rp
      JOIN dbo.NXA_Roles r ON rp.RoleId = r.RoleId
      JOIN dbo.NXA_Permissions p ON rp.PermissionId = p.PermissionId
      WHERE r.RoleCode = 'admin'
      ORDER BY p.ModuleCode, p.PermissionCode
    `);
    console.log(JSON.stringify(adminPermissionsQuery.recordset, null, 2));

  } finally {
    await closeSqlServerPool();
    console.log("\nDatabase pool closed successfully.");
  }
}

verify().catch((err) => {
  console.error("Verification failed:", err);
  process.exit(1);
});
