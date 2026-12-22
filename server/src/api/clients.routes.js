/**
 * @file REST route for the client list.
 * @module api/clients
 */

const express = require('express');
const clientsService = require('../services/clients.service');
const { requireAdmin } = require('../security');

const router = express.Router();

/**
 * `GET /api/clients` - every known client, connected or not, including those
 * restored from `STATE_FILE`. Same data as the `clientListUpdate` socket event.
 * When `ADMIN_TOKEN` is set it requires `Authorization: Bearer <token>`
 * (`401` without it, `429` after too many wrong tokens).
 *
 * @name GET /api/clients
 * @function
 * @param {import('express').Request} req
 * @param {import('express').Response} res - `200` with {@link module:protocol~ClientState}[].
 * @example
 * // curl -k https://localhost:3000/api/clients
 * [{ "clientId": "client-k3j9x0a1b", "nickname": "Schermo 1", "status": "Connesso", ... }]
 */
router.get('/clients', requireAdmin, (req, res) => {
    res.json(clientsService.getClientsListForApi());
});

module.exports = router;
