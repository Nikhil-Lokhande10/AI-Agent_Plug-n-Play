# Security policy

## Reporting a vulnerability

Please report security problems privately, never in a public issue.

- Email: the security contact named in your support contract (until a dedicated address exists, the PDRL product owner).
- Include: the version, what you did, what happened, and the impact you expect. Do not include customer data.
- We acknowledge within 2 working days, give a first assessment within 5, and agree a disclosure date with you. We fix critical issues in a patch release as fast as we can and publish an advisory (`docs/security/advisory-template.md`) once customers can upgrade.

## Supported versions

The latest release line receives security fixes. Offline and sovereign installations receive fixes as signed offline bundles.

## What is in scope

The core, executor, CLI, first-party packs, the desktop agent and the installers. The security model is in the architecture plan (Part A) and the contracts under `docs/contracts/`; the automated suites are listed in `docs/contracts/ops-v1.md` and `docs/security/suites.md`.
