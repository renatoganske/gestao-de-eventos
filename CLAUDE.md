# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Spring Boot 3.3.0 / Java 21 backend for managing photography event bookings ("gestao de trabalhos de fotografos"): customers, events, event venues, HDs (storage drives), and professionals. The Maven project root is the `gestao-de-eventos/` subdirectory (not the repo root). All commands below assume that directory as the working directory.

## Commands

Run from `gestao-de-eventos/`:

- Build: `./mvnw clean install` (`mvnw.cmd` on native Windows shells)
- Run the app: `./mvnw spring-boot:run`
- Run all tests: `./mvnw test`
- Run a single test class: `./mvnw test -Dtest=GestaoDeEventosApplicationTests`

Config is split by Spring profile (ADR-0014): `application.properties` holds settings shared across environments, `application-dev.properties` (active by default) has the local Postgres connection (`jdbc:postgresql://localhost:5432/gestaodeeventosdb`, user `postgres`), and `application-prod.properties` reads `DATASOURCE_URL`/`DATASOURCE_USERNAME`/`DATASOURCE_PASSWORD` from the environment instead. `spring.jpa.hibernate.ddl-auto=validate` — Flyway owns the schema (see `db/migration/`), Hibernate only checks entities match it. There's a commented-out property in `application-dev.properties` to disable the datasource auto-configuration for running without a DB.

A `docker-compose.yml` at the repo root brings up a matching Postgres instance (`docker compose up -d`) — this is the standard way to get a local DB running, rather than installing Postgres manually. `gestao-de-eventos/Dockerfile` (ADR-0015) builds a production image (multi-stage, `SPRING_PROFILES_ACTIVE=prod` by default); The root `Dockerfile` (ADR-0031) builds the single frontend + backend image (build context: repo root); public SPA files and routes are an explicit list in `configs/web/SpaRoutes`, so a new React route in `App.tsx` must be added there. The production stack for the VPS lives in `deploy/` (ADR-0032: app, PostgreSQL 18, Caddy; secrets only in the untracked `deploy/.env`), with a public `GET /api/health`. Backup/restore scripts are in `deploy/backup/` (ADR-0033, server runbook in `docs/runbooks/vps-setup.md`); after changing them run `bash deploy/backup/test/run-in-docker.sh` (needs Docker; not part of CI). `.github/workflows/ci.yml` (ADR-0013) runs `./mvnw clean test` against an ephemeral Postgres on every push/PR to `develop`/`main`.

**Build with JDK 21, not whatever `java` resolves to by default.** This machine's default `JAVA_HOME`/`PATH` point at JDK 25, which silently breaks Lombok 1.18.32 (the version Spring Boot 3.3.0 pins) — annotation processing no-ops with no warning, so `@Builder`/`@Getter`/`@Setter`/`@RequiredArgsConstructor` never generate, and compilation fails with confusing "cannot find symbol: builder()/setX()" errors. Point `JAVA_HOME` at a JDK 21 install (e.g. `C:\Program Files\Java\jdk-21` on this machine) before running any `mvnw` command.

Swagger/OpenAPI UI is served at `/swagger-ui.html` (raw docs at `/api-docs`) once the app is running.

Run from `frontend/` (React + TypeScript + Vite SPA, ADR-0012 — see `frontend/README.md` for the fuller dev/build/test walkthrough):

- Install: `npm install --legacy-peer-deps` (**the flag is required**, not optional — see below)
- Dev server: `npm run dev` (proxies `/api` to the backend on `:8080`)
- Run tests: `npm test` (Vitest + React Testing Library + jsdom, ADR-0019)
- Build for production (copies the build into the backend's static resources): `npm run build:backend`

**Always pass `--legacy-peer-deps` to `npm install`/`npm ci` in `frontend/`.** This machine's npm (9.7.1) has an arborist bug (`Cannot read properties of null (reading 'edgesOut')`) triggered by Vitest's optional peer dependencies (`msw`, `@vitest/ui`, browser providers) — both `npm install` and `npm ci` fail without the flag. `frontend/package-lock.json` was generated with it, so `npm ci` also needs it to install cleanly from the lockfile (otherwise it reports lockfile entries as "missing").

Run from `api/` — the TypeScript rewrite of the backend for Cloudflare Workers + D1 (ADR-0034, plan and step status in `docs/plano-reescrita-typescript.md`). It is built step by step alongside the Java backend, which stays in production until the cutover; **a fix to the Java API before the cutover must be repeated here**. The same `--legacy-peer-deps` rule applies (Vitest's `vite` peer is pinned as an explicit dev dependency for this reason).

- Install: `npm install --legacy-peer-deps`
- Run tests: `npm test` (Vitest inside the Workers runtime via `@cloudflare/vitest-plugin`, local D1 and Durable Objects, no Cloudflare account needed); typecheck: `npm run typecheck`. Both run in the `api-test` CI job.
- Dev server: copy `.dev.vars.example` to `.dev.vars`, run `npm run db:migrate:local`, create a login with `$env:NEW_USER_PASSWORD = '...'; npm run user:create -- <username>` (password only inline, never in a file; the same command resets an existing user's password), then `npm run dev`.
- Copy and compare (step 7): `npm run copy:neon` copies the Neon data into D1 and checks the counts; `npm run compare:contract` compares GET responses of the Java API and the local Worker. Usage and env vars are at the top of each script in `api/scripts/`; secrets only inline, and the generated files stay in the git-ignored `api/.copy/`.
- Export: `npm run export:json` reads Neon (read-only) and writes all data except users to `api/.copy/export.json`; the Neon URL only inline.
- Schema: `api/migrations/*.sql`, applied by `wrangler d1 migrations apply`. Searchable names have a lower-case `*_norm` column (search) and an unaccented `*_sort` column (ordering), both filled by the API, because SQLite's `lower()`/`LIKE` don't handle accents. D1 has no interactive transactions: multi-table writes go in one `batch()`.

## Architecture

**Controller split into interface + impl.** Each REST resource has an `I<Name>Controller` interface in `controllers/` carrying `@RequestMapping`, `@Validated`, and all Swagger/OpenAPI annotations (`@Tag`, `@Operation`), and a `@Component` implementation in `controllers/impl/` that implements the interface and only delegates to a service. When adding a new endpoint, add the route + Swagger docs on the interface method, and the actual logic call in the impl class.

**Layering:** Controller (interface + impl) → Service → Repository (Spring Data JPA) → Entity. Services are `@Service @RequiredArgsConstructor`, use constructor-injected repositories, and mark write operations `@Transactional`. Not-found cases use the `exceptions/NotFoundException` hierarchy — a resource-specific subclass per entity (`CustomerNotFoundException`, `EventNotFoundException`, `EventVenueNotFoundException`, `HdNotFoundException`, `ProfessionalNotFoundException`) caught by a global `exceptions/DomainExceptionHandler` (`@RestControllerAdvice`, added in GDE-7) that maps them to a `404` `ApiErrorDto`. New services should throw the specific resource exception, not a generic `RuntimeException`; the original `CustomerService` still throws plain `RuntimeException` for its not-found cases — that's documented debt, not the pattern to copy.

**DTO conversion lives on the entity/DTO, not in a mapper class.** Entities expose a `toResponseDto()` (or `toDTO()`) method that builds the response DTO; "create" DTOs (records) expose a `toEntity()` method that builds the entity via its Lombok `@Builder`. There is no MapStruct/ModelMapper — follow this manual conversion convention for new entities.

**Naming: the PT→EN migration (GDE-15) is finished.** Decided 2026-09-22 (ADR in `docs/spec-gestao-de-eventos.md` §9). Entity classes, DTOs, repositories, services, and controllers are all in English now (`Customer`/`CustomerRepository`/`ICustomerController`+`CustomerController`/`CustomerService`, `Event`/`EventRepository`, `EventVenue`/`EventVenueRepository`, `Professional`/`ProfessionalRepository`), and DB table names (`@Entity(name = "TB_CUSTOMER")`, `TB_EVENT`, `TB_EVENT_VENUE`, etc.) and `@Column` names have been renamed to English too. There's no more Portuguese naming debt to track here.

**Which resources have a full controller/service is a moving target — check `controllers/` (and its `impl/` subpackage) and `services/` for the current, authoritative list rather than trusting an enumeration in this doc.** Use the `Customer` stack (`ICustomerController` / `CustomerController` / `CustomerService`) as the template when building out a new resource's controller/service.

**Entity relationships:** `Event` is the central entity — `@ManyToOne` to `Hd`; since GDE-51 (ADR-0026) venues go through an `EventEventVenue` association (table `TB_EVENT_EVENT_VENUE`, optional free-text `role` such as "Cerimônia"/"Recepção"), so an event can have several venues. The `Event`↔`Professional` relationship is not a plain `@ManyToMany`; GDE-6 replaced it with an `EventProfessional` association entity (composite key `EventProfessionalId`, table `TB_EVENT_PROFESSIONAL`) carrying a `roleInEvent` field, with `Event.eventProfessionals` as the `@OneToMany` side. `Event`↔`Customer` follows the same pattern since GDE-49 (ADR-0025): `EventCustomer` (composite key `EventCustomerId`, table `TB_EVENT_CUSTOMER`) with a `contracting` flag (at most one per event), `Event.eventCustomers` as the `@OneToMany` side — one customer per person, several per event. All entity IDs are `UUID` with `GenerationType.AUTO`.

## Development workflow

Task tracking lives on **GitHub Issues** in this repository (decided 2026-12-01; it replaces the Jira board "Gestão de Eventos", whose `GDE-N` references remain in older code, docs and commits). Create and edit issues with the `gh` CLI. Every issue needs a user story ("Como… quero… para que…"), technical context, and an acceptance-criteria checklist — not a terse technical description. **The repository is public, and so are its issues:** never put server addresses, credentials, pending security work or customer data in them. Reference the issue number in the PR description; PRs into `develop` don't close issues automatically, because GitHub only does that on merges into the default branch (`main`).

For every task pulled from the issue list:

1. **Branch from `develop`** using a semantic prefix matching the change type: `feat/`, `fix/`, `chore/`, `refactor/`, `test/`, `docs/` (e.g. `feat/event-crud`, `fix/application-properties-encoding`). This now applies to `frontend/` work too — decided 2026-09-25, once the backend merged to `main`: the `frontend` integration branch (used 2026-09-24–2026-09-25 to isolate the early bootstrap, GDE-20/PR #24) is retired once its batch merge into `develop` lands; new frontend branches target `develop` directly like everything else.
2. **Write unit tests** covering the change — no task is done without tests.
3. **Run the full test suite** (`./mvnw test`) before opening a PR; if anything is broken (by this change or pre-existing), fix it as part of the task.
4. **Open a PR** and stop — wait for Renato's review, approval, and merge. Never merge your own PR.
5. Only start the next task once Renato says the previous one was merged and tells you to pull the next one. Don't chain tasks autonomously.
6. Any decision that changes architecture (new dependency/tool, schema-management approach, cross-cutting convention) gets its own ADR document in `docs/adr/` (`NNNN-slug.md`, one file per decision: Data/Status/Contexto/Decisão/Racional), written through the `software-architect` skill's lens — don't just fold it into other docs in passing.

**Releases and merge methods (ADR-0023).** Versioning is automated by release-please: it reads Conventional Commit titles on `main` (`feat` → minor, `fix` → patch, `feat!`/`BREAKING CHANGE:` → major; `chore`/`docs`/`test`/`style`/`refactor` don't bump) and opens a release PR that bumps `gestao-de-eventos/pom.xml` and `CHANGELOG.md`; merging it creates the tag and GitHub Release. So: PR titles must use a Conventional Commit prefix, feature PRs into `develop` are **squash**-merged (the PR title becomes the commit), and `develop` → `main` PRs must be merged with a **merge commit**, never squash (squash was what caused the 22 conflicts in PR #50 and hides the individual commits from release-please). Don't edit the version in `pom.xml` by hand.

**Parallel agents in isolated worktrees.** When multiple tasks run in parallel via `isolation: "worktree"`, the worktree has repeatedly (not once) been provisioned at the repository's very first commit instead of the current branch tip — a harness-level quirk, reported upstream, not something this repo can fix. Before doing anything else in an isolated worktree — before writing a file, before running a build — check `git log --oneline -3`: if it shows only `Initial commit` instead of recent project history, the worktree is on the wrong base. Fix it first: `git fetch origin && git checkout -b <branch-name> origin/develop`. Skipping this check wastes a full implementation cycle discovering the same problem the hard way.

## Scope & approval

Renato likes hearing new ideas, but new scope always needs his sign-off before it's built. Concretely:

- New features, entities/fields, schema changes, dependencies, or endpoints beyond what was explicitly asked for must be **proposed and approved before implementation** — never add them silently as a side effect of another task, however small or "obviously good" they seem.
- If you spot an opportunity, gap, or improvement while working, say so and wait for confirmation instead of building it.
- This applies to `docs/prd.md` and `docs/spec-gestao-de-eventos.md` too — don't write new scope into those docs unprompted; propose it first.
