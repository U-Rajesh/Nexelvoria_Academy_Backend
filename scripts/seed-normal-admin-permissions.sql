-- =========================================================================================
-- Nexelvoria Academy - Final Seed Script: Normal Admin Role Permissions
-- Target Environment: Microsoft SQL Server 2025 (NexelvoriaAcademyDB)
-- Purpose: Map exactly 48 verified, deployment-ready operational permissions to RoleId 3 (admin).
--
-- Safety & Validation Guarantees:
-- 1. Pre-validation: Validates all target permission codes against dbo.NXA_Permissions before write.
-- 2. Idempotent: Uses NOT EXISTS checks to prevent duplicate assignments.
-- 3. Scoped: Operates strictly on RoleCode = 'admin' (RoleId = 3).
-- 4. Non-Destructive: Preserves all Super Admin, Teacher, and Student permissions untouched.
-- 5. Atomic: Wrapped in a transaction with structured rollback and error reporting.
--
-- Exclusions:
-- - Excludes NOTIFICATION_BROADCAST (System-wide broadcast restricted to Super Admin).
-- - Excludes CERTIFICATE_ISSUE and CERTIFICATE_REISSUE (Blocked pending CER-001 pass marks).
-- - Excludes REFUND_VIEW and TEST_EVALUATE (Pending business owner approval).
-- =========================================================================================

SET NOCOUNT ON;
SET XACT_ABORT ON;

BEGIN TRANSACTION;

BEGIN TRY
    -- 1. Verify target role exists
    DECLARE @AdminRoleId INT;
    SELECT @AdminRoleId = RoleId
    FROM dbo.NXA_Roles
    WHERE RoleCode = 'admin';

    IF @AdminRoleId IS NULL
    BEGIN
        RAISERROR('Target role ''admin'' not found in dbo.NXA_Roles. Aborting.', 16, 1);
    END;

    PRINT 'Target role verified: RoleId ' + CAST(@AdminRoleId AS VARCHAR(10)) + ' (admin).';

    -- 2. Define the 48 confirmed deployment-ready permissions
    DECLARE @TargetPermissions TABLE (PermissionCode VARCHAR(100) PRIMARY KEY);

    INSERT INTO @TargetPermissions (PermissionCode)
    VALUES
        -- Student Management & Admission Lifecycle (6)
        ('STUDENT_VIEW'),
        ('STUDENT_CREATE'),
        ('STUDENT_APPROVE'),
        ('STUDENT_REJECT'),
        ('STUDENT_STATUS_UPDATE'),
        ('STUDENT_UPDATE'),

        -- Faculty / Teacher Management (5)
        ('TEACHER_VIEW'),
        ('TEACHER_CREATE'),
        ('TEACHER_UPDATE'),
        ('TEACHER_ALLOCATE'),
        ('TEACHER_STATUS_UPDATE'),

        -- Batch & Cohort Management (4)
        ('BATCH_VIEW'),
        ('BATCH_CREATE'),
        ('BATCH_UPDATE'),
        ('BATCH_STATUS_UPDATE'),

        -- Course Management (4) - Includes institute-scoped creation and lifecycle
        ('COURSE_VIEW'),
        ('COURSE_CREATE'),
        ('COURSE_UPDATE'),
        ('COURSE_STATUS_UPDATE'),

        -- Student Enrollment (3)
        ('ENROLLMENT_VIEW'),
        ('ENROLLMENT_CREATE'),
        ('ENROLLMENT_UPDATE'),

        -- Session Attendance (3)
        ('ATTENDANCE_VIEW'),
        ('ATTENDANCE_MARK'),
        ('ATTENDANCE_UPDATE'),

        -- Learning Management System (LMS) (3)
        ('LMS_VIEW'),
        ('LMS_CONTENT_CREATE'),
        ('LMS_CONTENT_UPDATE'),

        -- Assignments & Academic Oversight (4)
        ('ASSIGNMENT_VIEW'),
        ('ASSIGNMENT_CREATE'),
        ('ASSIGNMENT_UPDATE'),
        ('ASSIGNMENT_EVALUATE'),

        -- Tests & Exam Retake Authorizations (4)
        ('TEST_VIEW'),
        ('TEST_CREATE'),
        ('TEST_UPDATE'),
        ('TEST_RETAKE_AUTHORIZE'),

        -- Student Certification Read (1)
        ('CERTIFICATE_VIEW'),

        -- Support & Helpdesk (3)
        ('SUPPORT_VIEW'),
        ('SUPPORT_RESPOND'),
        ('SUPPORT_MANAGE'),

        -- Communications & Notifications (2)
        ('NOTIFICATION_VIEW'),
        ('NOTIFICATION_CREATE'),

        -- Operational Reports & Exports (2)
        ('REPORT_VIEW'),
        ('REPORT_EXPORT'),

        -- Institute Information & Non-Sensitive Settings (2)
        ('INSTITUTE_VIEW'),
        ('SETTINGS_VIEW'),

        -- Financial & Placement Oversight (2)
        ('PAYMENT_VIEW'),
        ('PLACEMENT_VIEW');

    -- 3. Pre-validate: ensure every permission code exists in dbo.NXA_Permissions
    DECLARE @MissingCount INT;
    SELECT @MissingCount = COUNT(*)
    FROM @TargetPermissions tp
    WHERE NOT EXISTS (
        SELECT 1
        FROM dbo.NXA_Permissions p
        WHERE p.PermissionCode = tp.PermissionCode
    );

    IF @MissingCount > 0
    BEGIN
        RAISERROR('One or more permission codes do not exist in dbo.NXA_Permissions. Aborting.', 16, 1);
    END;

    PRINT 'Pre-validation successful: all 48 permission codes exist in dbo.NXA_Permissions.';

    -- 4. Idempotently insert missing role-permission mappings
    INSERT INTO dbo.NXA_RolePermissions (RoleId, PermissionId, GrantedAt)
    SELECT
        @AdminRoleId,
        p.PermissionId,
        SYSUTCDATETIME()
    FROM @TargetPermissions tp
    JOIN dbo.NXA_Permissions p ON p.PermissionCode = tp.PermissionCode
    WHERE NOT EXISTS (
        SELECT 1
        FROM dbo.NXA_RolePermissions rp
        WHERE rp.RoleId = @AdminRoleId AND rp.PermissionId = p.PermissionId
    );

    DECLARE @InsertedCount INT = @@ROWCOUNT;
    PRINT 'Assigned ' + CAST(@InsertedCount AS VARCHAR(10)) + ' new permission(s) to RoleId ' + CAST(@AdminRoleId AS VARCHAR(10)) + '.';

    -- 5. Commit transaction
    COMMIT TRANSACTION;

    -- 6. Verification output
    SELECT
        r.RoleId,
        r.RoleCode,
        r.RoleName,
        COUNT(rp.PermissionId) AS TotalAssignedPermissions
    FROM dbo.NXA_Roles r
    LEFT JOIN dbo.NXA_RolePermissions rp ON r.RoleId = rp.RoleId
    WHERE r.RoleId = @AdminRoleId
    GROUP BY r.RoleId, r.RoleCode, r.RoleName;

    PRINT 'Normal Admin permission mapping verified successfully.';

END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0
        ROLLBACK TRANSACTION;

    DECLARE @ErrorMessage NVARCHAR(4000) = ERROR_MESSAGE();
    DECLARE @ErrorSeverity INT = ERROR_SEVERITY();
    DECLARE @ErrorState INT = ERROR_STATE();

    PRINT 'ERROR encountered: ' + @ErrorMessage;
    RAISERROR(@ErrorMessage, @ErrorSeverity, @ErrorState);
END CATCH;
