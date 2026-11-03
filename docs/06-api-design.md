# API contracts

[OpenAPI](openapi.yaml) defines the Banking web API. [University OpenAPI](university-openapi.yaml) defines authenticated service integration. Banking obtains the payer from authentication and the obligation terms from University. Terms acceptance is versioned. Banking returns a common error envelope and scopes payment status and history to the payer. Missing and foreign payment IDs return the same 404.

- Initiation returns a stable 201 and status URL. Same-key replay sends no extra OTP. Read the status URL for current OTP delivery state.
- Valid OTP verification commits durable authorization and returns 202 with PROCESSING and a status URL. Same-key replay returns the stored response. After a timeout, poll the status URL or replay the original key.
- Status and history use authoritative Banking DAOs. History exposes attempts with pending, successful, failed and reversed status. Balance reflects actual postings. Receipt delivery follows SUCCEEDED.
- University lookup supplies the canonical obligation ID, version and full amount. Confirmation uses a stable bank payment ID and payload. University accepts once or records a terminal rejection. A fingerprint conflict is distinct from terminal rejection. Inquiry reads authoritative terminal results. A missing inquiry result remains ambiguous.
