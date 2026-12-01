import { Router, type RequestHandler } from "express";

import { requireAdmin, requirePermission } from "../../middleware/authorize.middleware";
import { PERMISSIONS } from "../auth/permissions";
import { validate } from "../../middleware/validate.middleware";
import { createCourseController } from "./course.controller";
import { createCourseService, type CourseServiceDeps } from "./course.service";
import {
  courseIdParamsSchema,
  courseSlugParamsSchema,
  courseStatusBodySchema,
  createCourseBodySchema,
  curriculumBodySchema,
  prerequisitesBodySchema,
  manageCourseListQuerySchema,
  publicCourseListQuerySchema,
  updateCourseBodySchema,
} from "./course.validation";

/**
 * Routes owned by the `courses` module, mounted at `/courses` by
 * src/routes/index.ts (which applies `/api/v1`).
 *
 * PUBLIC - anonymous, read-only (Step 1):
 *   GET    /courses                       catalogue          api-contracts 7 #1
 *   GET    /courses/:slug                 one course         7 #2
 *
 * MANAGEMENT - admin + super_admin only (Step 2A):
 *   GET    /courses/manage                all incl. drafts   7 #3
 *   GET    /courses/manage/:courseId      read for editing   7 #4
 *   POST   /courses                       create             7 #5
 *   PATCH  /courses/:courseId             update metadata    7 #6
 *   PUT    /courses/:courseId/curriculum  replace tree       7 #7
 *   PATCH  /courses/:courseId/status      lifecycle status   7 #8
 *   PATCH  /courses/:courseId/publish     toggle visibility  7 #9
 *
 * Authorization: `requireAdmin` (ADMIN_ROLES - admin, super_admin).
 * The contract also grants TEACHERS #3, #4, #6, #7 for allocated courses
 * only. That is deferred until the identity contract and allocation lookup
 * exist: adding `teacher` to these guards without the allocation check
 * would let every teacher edit every course the day authentication lands.
 *
 * Authentication is supplied through the optional `authenticate` option, the
 * same seam the `students` module uses. OMITTED, nothing sets `req.principal`
 * and every management route answers 401 - which is still production's
 * behaviour today, because wiring authentication there needs a registered
 * session adapter and is the backend lead's decision.
 *
 * Middleware order per route: GUARD FIRST, then validate. An anonymous
 * caller must get 401 - never a 422 that describes the expected input.
 */
export interface CourseRoutesOptions extends CourseServiceDeps {
  /**
   * Authentication middleware, which populates `req.principal`.
   *
   * OPTIONAL. Omitted, `requireAdmin` finds no principal and fails closed
   * with 401 - the behaviour production has today, unchanged.
   *
   * It matters because `requireAdmin` ALONE is not enough: without
   * `authenticate` running first there is no identity to authorise, so a
   * perfectly valid admin token is refused. That was a real defect caught by
   * `tests/authorization-matrix.test.ts` - the management endpoints returned
   * 401 for every caller, admin included.
   */
  authenticate?: RequestHandler;
}

export const createCourseRoutes = (options: CourseRoutesOptions): Router => {
  // Management actions are audited by the repository, in the change's transaction.
  const controller = createCourseController(createCourseService(options));
  const router = Router();

  /**
   * Guards for one management route, in order: authenticate, then authorise.
   * Public catalogue routes take neither.
   */
  const guards: RequestHandler[] =
    options.authenticate === undefined
      ? [requireAdmin]
      : [options.authenticate, requireAdmin];

  // --- static `/manage` paths: MUST be registered before `/:slug` ----------
  // Otherwise Express matches "manage" as a slug. "manage" is also a
  // reserved slug (RESERVED_COURSE_SLUGS), so no course can shadow it.
  router.get(
    "/manage",
    ...guards,
    requirePermission(PERMISSIONS.COURSE_VIEW),
    validate({ query: manageCourseListQuerySchema }),
    controller.listManaged,
  );

  router.get(
    "/manage/:courseId",
    ...guards,
    requirePermission(PERMISSIONS.COURSE_VIEW),
    validate({ params: courseIdParamsSchema }),
    controller.getManagedById,
  );

  router.get(
    "/manage/:courseId/prerequisites",
    ...guards,
    requirePermission(PERMISSIONS.COURSE_VIEW),
    validate({ params: courseIdParamsSchema }),
    controller.getPrerequisites,
  );

  // --- public ----------------------------------------------------------------
  router.get("/", validate({ query: publicCourseListQuerySchema }), controller.listPublic);

  router.get("/:slug", validate({ params: courseSlugParamsSchema }), controller.getPublicBySlug);

  // --- management writes -----------------------------------------------------
  router.post("/", ...guards, requirePermission(PERMISSIONS.COURSE_CREATE), validate({ body: createCourseBodySchema }), controller.create);

  router.patch(
    "/:courseId",
    ...guards,
    requirePermission(PERMISSIONS.COURSE_UPDATE),
    validate({ params: courseIdParamsSchema, body: updateCourseBodySchema }),
    controller.update,
  );

  router.put(
    "/:courseId",
    ...guards,
    requirePermission(PERMISSIONS.COURSE_UPDATE),
    validate({ params: courseIdParamsSchema, body: updateCourseBodySchema }),
    controller.update,
  );

  router.put(
    "/:courseId/curriculum",
    ...guards,
    requirePermission(PERMISSIONS.COURSE_UPDATE),
    validate({ params: courseIdParamsSchema, body: curriculumBodySchema }),
    controller.replaceCurriculum,
  );

  router.put(
    "/:courseId/prerequisites",
    ...guards,
    requirePermission(PERMISSIONS.COURSE_UPDATE),
    validate({ params: courseIdParamsSchema, body: prerequisitesBodySchema }),
    controller.replacePrerequisites,
  );

  router.patch(
    "/:courseId/status",
    ...guards,
    requirePermission(PERMISSIONS.COURSE_STATUS_UPDATE),
    validate({ params: courseIdParamsSchema, body: courseStatusBodySchema }),
    controller.setStatus,
  );

  // No body schema: the toggle reads no client input beyond the id.
  router.patch(
    "/:courseId/publish",
    ...guards,
    requirePermission(PERMISSIONS.COURSE_STATUS_UPDATE),
    validate({ params: courseIdParamsSchema }),
    controller.togglePublish,
  );

  return router;
};
