import { Router } from 'express';
import { fileURLToPath } from 'url';
import path from 'path';
import multer from 'multer';
import * as adminController from '../controllers/adminController.js';
import * as testimonialController from '../controllers/testimonialController.js';
import * as essayController from '../controllers/essayController.js';
import * as contactController from '../controllers/contactController.js';
import { authenticate, authorize } from '../middleware/auth.js';
import {
  bookingRestrictionsRules,
  businessContactInfoRules,
  businessHoursRules,
  massageBedCreateRules,
  massageBedUpdateRules,
  membershipPlanCreateRules,
  membershipPlanUpdateRules,
  schedulingSettingsRules,
  serviceCreateRules,
  serviceUpdateRules,
  therapistCreateRules,
  therapistUpdateRules,
  testimonialCreateRules,
  testimonialUpdateRules,
  essayCreateRules,
  essayUpdateRules,
  essayReorderRules,
  travelSettingsRules,
  validate,
} from '../validators/adminValidators.js';
import { contactListRules } from '../validators/contactValidators.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const headshotStorage = multer.diskStorage({
  destination: path.join(__dirname, '..', '..', 'public', 'headshots'),
  filename(_req, file, cb) {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`);
  },
});

const uploadHeadshot = multer({
  storage: headshotStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter(_req, file, cb) {
    cb(null, /^image\/(jpeg|png|webp)$/.test(file.mimetype));
  },
}).single('headshot');

const essayPdfStorage = multer.diskStorage({
  destination: path.join(__dirname, '..', '..', 'public', 'essays', 'pdfs'),
  filename(_req, file, cb) {
    const ext = path.extname(file.originalname).toLowerCase() || '.pdf';
    cb(null, `${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`);
  },
});

const uploadEssayPdf = multer({
  storage: essayPdfStorage,
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter(_req, file, cb) {
    cb(null, file.mimetype === 'application/pdf');
  },
}).single('pdf');

const essayHeroStorage = multer.diskStorage({
  destination: path.join(__dirname, '..', '..', 'public', 'essays', 'images'),
  filename(_req, file, cb) {
    const ext = path.extname(file.originalname).toLowerCase() || '.jpg';
    cb(null, `${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`);
  },
});

const uploadEssayHeroImage = multer({
  storage: essayHeroStorage,
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter(_req, file, cb) {
    cb(null, /^image\/(jpeg|png|webp)$/.test(file.mimetype));
  },
}).single('heroImage');

const router = Router();

router.use(authenticate, authorize('owner'));

// ── Dashboard ─────────────────────────────────────────────────────────────────
router.get('/dashboard', adminController.getDashboard);

// ── Appointments (calendar) ───────────────────────────────────────────────────
router.get('/appointments', adminController.listAppointments);
router.patch('/appointments/:id/status', adminController.updateAppointmentStatus);
router.post('/appointments/:id/charge-no-show', adminController.chargeNoShow);
router.post('/appointments/:id/record-payment', adminController.recordInPersonPayment);

// ── Revenue ───────────────────────────────────────────────────────────────────
router.get('/revenue', adminController.getRevenue);

// ── Marketing attribution ──────────────────────────────────────────────────────
router.get('/marketing-sources', adminController.getMarketingSources);
router.get('/attribution/timeseries', adminController.getAttributionTimeseries);
router.get('/attribution/appointments', adminController.listAttributedAppointments);

// ── Transfer requests ─────────────────────────────────────────────────────────
router.get('/transfer-requests', adminController.listTransferRequests);
router.post('/transfer-requests/:id/approve', adminController.approveTransferRequest);
router.post('/transfer-requests/:id/deny', adminController.denyTransferRequest);

// ── Audit logs ────────────────────────────────────────────────────────────────
router.get('/audit-logs', adminController.getAuditLogs);

// ── Remaining stubs ───────────────────────────────────────────────────────────
router.get('/users', adminController.listUsers);
router.put('/settings', adminController.updateSettings);

// ── Business details ──────────────────────────────────────────────────────────
router.get('/business', adminController.getBusinessDetails);
router.put('/business/hours/:dayOfWeek', businessHoursRules, validate, adminController.updateBusinessHours);
router.get('/business/restrictions', adminController.getBookingRestrictions);
router.put('/business/restrictions', bookingRestrictionsRules, validate, adminController.updateBookingRestrictions);
router.get('/business/scheduling-settings', adminController.getSchedulingSettings);
router.put('/business/scheduling-settings', schedulingSettingsRules, validate, adminController.updateSchedulingSettings);
router.get('/business/contact-info', adminController.getBusinessContactInfo);
router.put('/business/contact-info', businessContactInfoRules, validate, adminController.updateBusinessContactInfo);
router.get('/business/travel-settings', adminController.getTravelSettings);
router.put('/business/travel-settings', travelSettingsRules, validate, adminController.updateTravelSettings);

// ── Massage tables ────────────────────────────────────────────────────────────
router.get('/business/beds', adminController.listMassageBeds);
router.post('/business/beds', massageBedCreateRules, validate, adminController.createMassageBed);
router.put('/business/beds/:id', massageBedUpdateRules, validate, adminController.updateMassageBed);
router.delete('/business/beds/:id', adminController.deleteMassageBed);

// ── Services ──────────────────────────────────────────────────────────────────
router.get('/services', adminController.listServices);
router.post('/services', serviceCreateRules, validate, adminController.createService);
router.put('/services/:id', serviceUpdateRules, validate, adminController.updateService);
router.delete('/services/:id', adminController.deactivateService);

// ── Membership plans ──────────────────────────────────────────────────────────
router.get('/membership-plans', adminController.listMembershipPlans);
router.post('/membership-plans', membershipPlanCreateRules, validate, adminController.createMembershipPlan);
router.put('/membership-plans/:id', membershipPlanUpdateRules, validate, adminController.updateMembershipPlan);

// ── Therapist management ──────────────────────────────────────────────────────
router.get('/therapists', adminController.listTherapists);
router.post('/therapists', therapistCreateRules, validate, adminController.createTherapist);
router.get('/therapists/:id', adminController.getTherapist);
router.put('/therapists/:id', therapistUpdateRules, validate, adminController.updateTherapist);
router.post('/therapists/:id/headshot', uploadHeadshot, adminController.uploadTherapistHeadshot);
router.delete('/therapists/:id', adminController.deactivateTherapist);

// ── Testimonials ──────────────────────────────────────────────────────────────
router.get('/testimonials', testimonialController.listAll);
router.post('/testimonials', testimonialCreateRules, validate, testimonialController.createTestimonial);
router.put('/testimonials/:id', testimonialUpdateRules, validate, testimonialController.updateTestimonial);
router.delete('/testimonials/:id', testimonialController.deleteTestimonial);

// ── Essays ────────────────────────────────────────────────────────────────────
// /reorder precedes /:id so the literal segment is not swallowed by the param.
router.get('/essays', essayController.listAll);
router.post('/essays', essayCreateRules, validate, essayController.createEssay);
router.put('/essays/reorder', essayReorderRules, validate, essayController.reorderEssays);
router.get('/essays/:id', essayController.getEssay);
router.put('/essays/:id', essayUpdateRules, validate, essayController.updateEssay);
router.post('/essays/:id/pdf', uploadEssayPdf, essayController.uploadEssayPdf);
router.post('/essays/:id/hero-image', uploadEssayHeroImage, essayController.uploadEssayHeroImage);
router.delete('/essays/:id', essayController.deleteEssay);

// ── CRM contacts ──────────────────────────────────────────────────────────────
// Read-only. Contacts are created by the public capture endpoint and removed
// only by unsubscribing, so there is deliberately no owner-side write here.
router.get('/contacts', contactListRules, validate, contactController.listContacts);
router.get('/contacts/stats', contactController.contactStats);
router.get('/contacts/export.csv', contactListRules, validate, contactController.exportContacts);

export default router;
