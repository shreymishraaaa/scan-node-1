const express = require('express');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');
const validate = require('../middleware/validate');
const asyncHandler = require('../utils/asyncHandler');
const { receiveWebhook } = require('../services/zohoForms.service');

// Public endpoints called by third-party services. Each URL carries a per-event secret token.
const router = express.Router();
const webhookLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: Number(process.env.WEBHOOK_RATE_LIMIT_MAX || 300),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many webhook calls. Please slow down.' },
});

// Zoho Forms can send the entry as JSON or as form fields.
router.use(express.urlencoded({ extended: true, limit: '100kb' }));

router.post(
  '/zoho-forms/:eventId/:token',
  webhookLimiter,
  validate.params(z.object({ eventId: z.string().uuid(), token: z.string().min(16).max(64) })),
  asyncHandler(async (req, res) => {
    res.status(200).json(await receiveWebhook({ eventId: req.params.eventId, token: req.params.token, body: req.body }));
  })
);

module.exports = router;
