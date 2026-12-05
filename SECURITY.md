# Security Policy

## Architecture Principles

- This plugin communicates only with local ACP agent processes over `stdio`.
- It does not collect telemetry and does not connect to plugin-operated cloud services.
- It does not store, copy, or extract provider credentials.
- Temporary clipboard attachments live under `<Vault>/.obsidian/plugins/obsidian-ai-workspace/data/tmp-attachments/` and expire after the configured retention period (`7` days by default).

## Reporting a Vulnerability

Please report security issues privately through GitHub Security Advisories on the repository. Do not open public issues with exploit details or sensitive logs.
