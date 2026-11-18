<?php

return [
    // Page size for GET /api/accounts/{id}/entries.
    'entries_per_page' => 20,

    // Shared secret that the USSD and gateway services send as "Authorization: Bearer <token>".
    'service_token' => env('SERVICE_TOKEN'),
];