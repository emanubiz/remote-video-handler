const express = require('express');
const clientsService = require('../services/clients.service');

const router = express.Router();

router.get('/clients', (req, res) => {
    res.json(clientsService.getClientsListForApi());
});

module.exports = router;
