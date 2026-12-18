/**
 * @file REST route for the client list.
 * @module api/clients
 */

const express = require('express');
const clientsService = require('../services/clients.service');

const router = express.Router();

/**
 * `GET /api/clients` - every client the server has seen since it started,
 * connected or not. Same data as the `clientListUpdate` socket event.
 *
 * @name GET /api/clients
 * @function
 * @param {import('express').Request} req
 * @param {import('express').Response} res - `200` with {@link module:protocol~ClientState}[].
 * @example
 * // curl -k https://localhost:3000/api/clients
 * [{ "clientId": "client-k3j9x0a1b", "nickname": "Schermo 1", "status": "Connesso", ... }]
 */
router.get('/clients', (req, res) => {
    res.json(clientsService.getClientsListForApi());
});

module.exports = router;
