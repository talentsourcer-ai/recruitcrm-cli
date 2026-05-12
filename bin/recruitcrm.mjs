#!/usr/bin/env node

import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { spawn } from "node:child_process";

const DEFAULT_BASE_URL = "https://api.recruitcrm.io/v1";
const DEFAULT_DELAY_MS = 1100;
const CONFIG_PATH = process.env.RECRUITCRM_CONFIG_PATH || resolve(
  process.env.XDG_CONFIG_HOME || resolve(homedir(), ".config"),
  "recruitcrm-cli",
  "config.json"
);
const RESOURCE_ENDPOINTS = {
  candidates: "candidates",
  contacts: "contacts",
  companies: "companies",
  jobs: "jobs",
  deals: "deals",
  notes: "notes",
  meetings: "meetings",
  tasks: "tasks",
  hotlists: "hotlists",
  placements: "placements",
  invoices: "invoices",
  webhooks: "webhooks",
  "custom-fields": "custom-fields",
  customfields: "custom-fields",
  "call-logs": "call-logs",
  calllogs: "call-logs",
};

const CANDIDATE_SEARCH_OPTIONS = {
  "first-name": "first_name",
  firstName: "first_name",
  first_name: "first_name",
  "last-name": "last_name",
  lastName: "last_name",
  last_name: "last_name",
  email: "email",
  phone: "contact_number",
  "contact-number": "contact_number",
  contactNumber: "contact_number",
  linkedin: "linkedin",
  state: "state",
  country: "country",
  organization: "current_organization",
  "current-organization": "current_organization",
  currentOrganization: "current_organization",
  position: "position",
  "created-from": "created_from",
  createdFrom: "created_from",
  "created-to": "created_to",
  createdTo: "created_to",
  "updated-from": "updated_from",
  updatedFrom: "updated_from",
  "updated-to": "updated_to",
  updatedTo: "updated_to",
  "owner-id": "owner_id",
  ownerId: "owner_id",
  "owner-email": "owner_email",
  ownerEmail: "owner_email",
  "owner-name": "owner_name",
  ownerName: "owner_name",
  "off-limit": "marked_as_off_limit",
  markedAsOffLimit: "marked_as_off_limit",
  exact: "exact_search",
  "exact-search": "exact_search",
  "candidate-slug": "candidate_slug",
  candidateSlug: "candidate_slug",
  "sort-by": "sort_by",
  sortBy: "sort_by",
  "sort-order": "sort_order",
  sortOrder: "sort_order",
  limit: "limit",
  page: "page",
};

const CONTACT_SEARCH_OPTIONS = {
  ...CANDIDATE_SEARCH_OPTIONS,
  "company-slug": "company_slug",
  companySlug: "company_slug",
  "contact-slug": "contact_slug",
  contactSlug: "contact_slug",
};

class CliError extends Error {
  constructor(message, statusCode = 1, details = undefined) {
    super(message);
    this.name = "CliError";
    this.statusCode = statusCode;
    this.details = details;
  }
}

class ApiError extends Error {
  constructor(message, status, details, rateLimit) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
    this.rateLimit = rateLimit;
  }
}

function parseArgs(argv) {
  const positionals = [];
  const flags = {};

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }

    const raw = arg.slice(2);
    const equalsIndex = raw.indexOf("=");
    const key = equalsIndex === -1 ? raw : raw.slice(0, equalsIndex);
    let value = equalsIndex === -1 ? undefined : raw.slice(equalsIndex + 1);

    if (value === undefined) {
      const next = argv[index + 1];
      if (next && !next.startsWith("--")) {
        value = next;
        index += 1;
      } else {
        value = true;
      }
    }

    if (flags[key] === undefined) {
      flags[key] = value;
    } else if (Array.isArray(flags[key])) {
      flags[key].push(value);
    } else {
      flags[key] = [flags[key], value];
    }
  }

  return { positionals, flags };
}

function hasFlag(flags, names) {
  return names.some((name) => flags[name] !== undefined);
}

function getFlag(flags, names, fallback = undefined) {
  for (const name of names) {
    if (flags[name] !== undefined) return flags[name];
  }
  return fallback;
}

function toBoolean(value) {
  if (typeof value === "boolean") return value;
  if (value === undefined) return undefined;
  if (["true", "1", "yes"].includes(String(value).toLowerCase())) return true;
  if (["false", "0", "no"].includes(String(value).toLowerCase())) return false;
  return Boolean(value);
}

function toNumber(value, name) {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isFinite(number)) throw new CliError(`--${name} must be a number`);
  return number;
}

function parseList(value) {
  if (value === undefined) return undefined;
  const values = Array.isArray(value) ? value : String(value).split(",");
  return values.map((item) => String(item).trim()).filter(Boolean);
}

function parseMaybeJson(value, name) {
  if (value === undefined) return undefined;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch (error) {
    throw new CliError(`--${name} must be valid JSON`);
  }
}

async function loadDotEnv() {
  const envPath = resolve(process.cwd(), ".env");
  const values = {};
  if (!existsSync(envPath)) return values;

  const content = await readFile(envPath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const index = trimmed.indexOf("=");
    if (index === -1) continue;
    const key = trimmed.slice(0, index).trim();
    let value = trimmed.slice(index + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values[key] = value;
    if (process.env[key] === undefined) process.env[key] = value;
  }
  return values;
}

async function readConfig() {
  if (!existsSync(CONFIG_PATH)) return {};
  try {
    return JSON.parse(await readFile(CONFIG_PATH, "utf8"));
  } catch (error) {
    throw new CliError(`Could not read RecruitCRM config at ${CONFIG_PATH}`);
  }
}

async function writeConfig(config) {
  await mkdir(dirname(CONFIG_PATH), { recursive: true });
  await writeFile(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
}

async function removeConfigToken() {
  if (!existsSync(CONFIG_PATH)) return false;
  const config = await readConfig();
  delete config.apiKey;
  delete config.updatedAt;
  if (Object.keys(config).length === 0) {
    await rm(CONFIG_PATH, { force: true });
  } else {
    await writeConfig(config);
  }
  return true;
}

async function readStdin() {
  if (process.stdin.isTTY) return "";
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function resolveApiKey(flags, context) {
  const flagKey = getFlag(flags, ["api-key", "apiKey"]);
  if (flagKey) return { apiKey: String(flagKey), source: "--api-key" };

  if (context.hadEnvBefore && process.env.RECRUIT_CRM_API_KEY) {
    return { apiKey: process.env.RECRUIT_CRM_API_KEY, source: "RECRUIT_CRM_API_KEY" };
  }

  if (context.dotEnv.RECRUIT_CRM_API_KEY) {
    return { apiKey: context.dotEnv.RECRUIT_CRM_API_KEY, source: ".env" };
  }

  if (process.env.RECRUIT_CRM_API_KEY) {
    return { apiKey: process.env.RECRUIT_CRM_API_KEY, source: "RECRUIT_CRM_API_KEY" };
  }

  if (context.config.apiKey) {
    return { apiKey: context.config.apiKey, source: CONFIG_PATH };
  }

  return { apiKey: undefined, source: undefined };
}

async function readPayload(flags) {
  const json = getFlag(flags, ["data-json", "data", "json-data"]);
  const file = getFlag(flags, ["from-file", "file"]);

  if (json !== undefined && file !== undefined) {
    throw new CliError("Use only one of --data-json or --from-file");
  }
  if (json !== undefined) return parseMaybeJson(json, "data-json");
  if (file !== undefined) {
    const content = await readFile(resolve(process.cwd(), String(file)), "utf8");
    try {
      return JSON.parse(content);
    } catch (error) {
      throw new CliError(`Could not parse JSON file: ${file}`);
    }
  }
  return undefined;
}

function appendParams(url, params) {
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    url.searchParams.set(key, String(value));
  }
}

function rateLimitFromHeaders(headers) {
  return {
    limit: headers.get("x-ratelimit-limit") ?? undefined,
    remaining: headers.get("x-ratelimit-remaining") ?? undefined,
    reset: headers.get("x-ratelimit-reset") ?? undefined,
  };
}

function normalizeResponseData(value) {
  if (Array.isArray(value)) return value;
  if (value && Array.isArray(value.data)) return value.data;
  return value;
}

class RecruitCRMClient {
  constructor({ apiKey, baseUrl }) {
    if (!apiKey) {
      throw new CliError("RecruitCRM API key is required. Set RECRUIT_CRM_API_KEY or pass --api-key.");
    }
    this.apiKey = apiKey;
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.rateLimit = {};
  }

  async request(method, endpoint, { params = {}, body, overrideGet = false } = {}) {
    const url = new URL(endpoint.replace(/^\//, ""), `${this.baseUrl}/`);
    appendParams(url, params);

    const headers = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: "application/json",
    };

    const fetchOptions = {
      method: overrideGet ? "POST" : method,
      headers,
    };

    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      fetchOptions.body = JSON.stringify(body);
    }

    if (overrideGet) {
      headers["X-HTTP-Method-Override"] = "GET";
      headers["X-Requested-Method"] = "GET";
    }

    const response = await fetch(url, fetchOptions);
    this.rateLimit = rateLimitFromHeaders(response.headers);
    const text = await response.text();
    const data = text ? parseJsonOrText(text) : null;

    if (!response.ok) {
      throw new ApiError(extractErrorMessage(data, response.statusText), response.status, data, this.rateLimit);
    }

    return { data, rateLimit: this.rateLimit, url: url.toString() };
  }
}

function normalizeBaseUrl(baseUrl) {
  const normalized = baseUrl.replace(/\/$/, "");
  const url = new URL(normalized);
  if (url.pathname === "" || url.pathname === "/") {
    url.pathname = "/v1";
    return url.toString().replace(/\/$/, "");
  }
  return normalized;
}

function parseJsonOrText(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function extractErrorMessage(data, fallback) {
  if (!data) return fallback || "Request failed";
  if (typeof data === "string") return data;
  if (data.message) return data.message;
  if (data.error) return data.error;
  if (data.errors) return Array.isArray(data.errors) ? data.errors.join(", ") : JSON.stringify(data.errors);
  return fallback || "Request failed";
}

function buildParams(flags, optionMap) {
  const params = {};
  for (const [flag, apiName] of Object.entries(optionMap)) {
    const value = flags[flag];
    if (value === undefined || params[apiName] !== undefined) continue;
    if (["limit", "page"].includes(apiName)) params[apiName] = toNumber(value, flag);
    else if (["marked_as_off_limit", "exact_search"].includes(apiName)) params[apiName] = toBoolean(value);
    else params[apiName] = value;
  }
  return params;
}

function customFieldsFromFlags(flags) {
  const customField = getFlag(flags, ["custom-field", "customField"]);
  if (customField === undefined) return undefined;
  const items = Array.isArray(customField) ? customField : [customField];
  return items.map((item) => {
    const [fieldId, filterType, ...rest] = String(item).split(":");
    if (!fieldId || !filterType) {
      throw new CliError("--custom-field must use fieldId:filterType:value, for example 9:contains:React");
    }
    return {
      field_id: toNumber(fieldId, "custom-field fieldId"),
      filter_type: filterType,
      filter_value: rest.join(":"),
    };
  });
}

function candidateClientFilters(flags) {
  const filters = {
    city: getFlag(flags, ["city"]),
    skillsAny: parseList(getFlag(flags, ["skills-any", "skillsAny"])),
    skillsAll: parseList(getFlag(flags, ["skills-all", "skillsAll"])),
    experienceMin: toNumber(getFlag(flags, ["experience-min", "experienceMin"]), "experience-min"),
    experienceMax: toNumber(getFlag(flags, ["experience-max", "experienceMax"]), "experience-max"),
    salaryMin: toNumber(getFlag(flags, ["salary-min", "salaryMin"]), "salary-min"),
    salaryMax: toNumber(getFlag(flags, ["salary-max", "salaryMax"]), "salary-max"),
  };
  return Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== undefined));
}

function hasClientFilters(filters) {
  return Object.keys(filters).length > 0;
}

function applyCandidateClientFilters(candidates, filters) {
  return candidates.filter((candidate) => {
    if (filters.city && String(candidate.city ?? "").toLowerCase() !== String(filters.city).toLowerCase()) return false;

    const candidateSkills = String(candidate.skill ?? "")
      .split(",")
      .map((skill) => skill.trim().toLowerCase())
      .filter(Boolean);

    if (filters.skillsAny?.length) {
      const matchesAny = filters.skillsAny.some((skill) => candidateSkills.some((candidateSkill) => candidateSkill.includes(skill.toLowerCase())));
      if (!matchesAny) return false;
    }

    if (filters.skillsAll?.length) {
      const matchesAll = filters.skillsAll.every((skill) => candidateSkills.some((candidateSkill) => candidateSkill.includes(skill.toLowerCase())));
      if (!matchesAll) return false;
    }

    if (filters.experienceMin !== undefined && (candidate.work_ex_year == null || candidate.work_ex_year < filters.experienceMin)) return false;
    if (filters.experienceMax !== undefined && (candidate.work_ex_year == null || candidate.work_ex_year > filters.experienceMax)) return false;

    const salary = parseSalary(candidate.current_salary);
    if (filters.salaryMin !== undefined && salary !== null && salary < filters.salaryMin) return false;
    if (filters.salaryMax !== undefined && salary !== null && salary > filters.salaryMax) return false;

    return true;
  });
}

function applyCandidateApiFiltersClientSide(candidates, filters) {
  const exact = Boolean(filters.exact_search);
  let filtered = candidates.filter((candidate) => {
    if (!candidateMatches(candidate.first_name, filters.first_name, exact)) return false;
    if (!candidateMatches(candidate.last_name, filters.last_name, exact)) return false;
    if (!candidateMatches(candidate.email, filters.email, exact)) return false;
    if (!candidateMatches(candidate.contact_number, filters.contact_number, exact)) return false;
    if (!candidateMatches(candidate.linkedin, filters.linkedin, exact)) return false;
    if (!candidateMatches(candidate.state, filters.state, true)) return false;
    if (!candidateMatches(candidate.country, filters.country, true)) return false;
    if (!candidateMatches(candidate.current_organization, filters.current_organization, exact)) return false;
    if (!candidateMatches(candidate.position, filters.position, exact)) return false;
    if (!candidateMatches(candidate.slug, filters.candidate_slug, true)) return false;

    if (filters.created_from && String(candidate.created_on ?? "") < String(filters.created_from)) return false;
    if (filters.created_to && String(candidate.created_on ?? "") > String(filters.created_to)) return false;
    if (filters.updated_from && String(candidate.updated_on ?? "") < String(filters.updated_from)) return false;
    if (filters.updated_to && String(candidate.updated_on ?? "") > String(filters.updated_to)) return false;

    return true;
  });

  if (filters.sort_by) {
    const field = filters.sort_by === "createdon" ? "created_on" : "updated_on";
    const direction = filters.sort_order === "asc" ? 1 : -1;
    filtered = filtered.sort((left, right) => String(left[field] ?? "").localeCompare(String(right[field] ?? "")) * direction);
  }

  return filtered;
}

function candidateMatches(actual, expected, exact) {
  if (expected === undefined || expected === null || expected === "") return true;
  const left = String(actual ?? "").toLowerCase();
  const right = String(expected).toLowerCase();
  return exact ? left === right : left.includes(right);
}

function parseSalary(value) {
  if (!value) return null;
  const parsed = Number.parseFloat(String(value).replace(/[$€,\s]/g, ""));
  return Number.isNaN(parsed) ? null : parsed;
}

function summarizeCandidate(candidate) {
  return {
    id: candidate.id,
    slug: candidate.slug,
    name: [candidate.first_name, candidate.last_name].filter(Boolean).join(" ").trim() || undefined,
    email: candidate.email,
    phone: candidate.contact_number,
    city: candidate.city,
    state: candidate.state,
    country: candidate.country,
    position: candidate.position,
    currentOrganization: candidate.current_organization,
    experienceYears: candidate.work_ex_year,
    skills: candidate.skill,
    linkedin: candidate.linkedin,
    updatedOn: candidate.updated_on,
    resourceUrl: candidate.resource_url,
  };
}

function summarizeContact(contact) {
  return {
    id: contact.id,
    slug: contact.slug,
    name: [contact.first_name, contact.last_name].filter(Boolean).join(" ").trim() || undefined,
    email: contact.email,
    phone: contact.contact_number,
    designation: contact.designation,
    company: contact.company_slug,
    city: contact.city,
    state: contact.state,
    country: contact.country,
    linkedin: contact.linkedin,
    updatedOn: contact.updated_on,
    resourceUrl: contact.resource_url,
  };
}

function summarizeCompany(company) {
  return {
    id: company.id,
    slug: company.slug,
    name: company.company_name,
    website: company.website,
    city: company.city,
    state: company.state,
    country: company.country,
    linkedin: company.linkedin,
    updatedOn: company.updated_on,
    resourceUrl: company.resource_url,
  };
}

function summarizeJob(job) {
  return {
    id: job.id,
    slug: job.slug,
    name: job.name,
    code: job.job_code,
    status: job.job_status,
    company: job.company_slug,
    city: job.city,
    state: job.state,
    country: job.country,
    locationType: job.job_location_type === 0 ? "on-site" : job.job_location_type === 1 ? "remote" : job.job_location_type === 2 ? "hybrid" : undefined,
    minimumExperience: job.minimum_experience,
    maximumExperience: job.maximum_experience,
    skills: job.job_skill,
    updatedOn: job.updated_on,
  };
}

function summarize(resource, value) {
  if (!hasValue(value)) return value;
  const mapper = {
    candidates: summarizeCandidate,
    contacts: summarizeContact,
    companies: summarizeCompany,
    jobs: summarizeJob,
  }[resource];

  if (!mapper) return value;
  if (Array.isArray(value)) return value.map(mapper);
  return mapper(value);
}

function hasValue(value) {
  return value !== null && value !== undefined;
}

async function fetchPages(client, endpoint, { params, body, overrideGet, maxPages, delayMs }) {
  const all = [];
  const limit = Number(params.limit ?? 100);
  let page = Number(params.page ?? 1);
  let pagesFetched = 0;

  while (true) {
    if (maxPages && pagesFetched >= maxPages) break;
    const result = await client.request("GET", endpoint, {
      params: { ...params, page, limit },
      body,
      overrideGet,
    });
    const items = normalizeResponseData(result.data);
    if (!Array.isArray(items) || items.length === 0) break;
    all.push(...items);
    pagesFetched += 1;
    if (items.length < limit) break;
    page += 1;
    if (delayMs > 0) await new Promise((resolvePromise) => setTimeout(resolvePromise, delayMs));
  }

  return { items: all, pagesFetched };
}

async function handleCandidates(client, action, args, flags) {
  if (action === "list") {
    const params = {
      limit: toNumber(getFlag(flags, ["limit"]), "limit"),
      page: toNumber(getFlag(flags, ["page"]), "page"),
    };
    const fetchAll = hasFlag(flags, ["all"]);
    if (fetchAll) {
      const result = await fetchPages(client, "/candidates", {
        params: { ...params, limit: params.limit ?? 100 },
        maxPages: toNumber(getFlag(flags, ["max-pages", "maxPages"]), "max-pages"),
        delayMs: toNumber(getFlag(flags, ["delay-ms", "delayMs"], DEFAULT_DELAY_MS), "delay-ms"),
      });
      return outputEnvelope({ resource: "candidates", action, count: result.items.length, pagesFetched: result.pagesFetched, filters: params, data: summarize("candidates", result.items), rateLimit: client.rateLimit });
    }

    const result = await client.request("GET", "/candidates", { params });
    const candidates = normalizeResponseData(result.data) ?? [];
    return outputEnvelope({ resource: "candidates", action, count: Array.isArray(candidates) ? candidates.length : undefined, filters: params, data: summarize("candidates", candidates), rateLimit: client.rateLimit });
  }

  if (["search", "search-all"].includes(action)) {
    const params = buildParams(flags, CANDIDATE_SEARCH_OPTIONS);
    const customFields = customFieldsFromFlags(flags);
    const body = customFields ? { custom_fields: customFields } : undefined;
    const requestParams = customFields ? {} : params;
    const endpoint = "/candidates/search";
    const clientFilters = candidateClientFilters(flags);
    const fetchAll = action === "search-all" || hasFlag(flags, ["all"]);

    let candidates;
    let pagesFetched;
    if (fetchAll) {
      const result = await fetchPages(client, endpoint, {
        params: { ...requestParams, limit: params.limit ?? 100 },
        body,
        overrideGet: Boolean(body),
        maxPages: toNumber(getFlag(flags, ["max-pages", "maxPages"]), "max-pages"),
        delayMs: toNumber(getFlag(flags, ["delay-ms", "delayMs"], DEFAULT_DELAY_MS), "delay-ms"),
      });
      candidates = result.items;
      pagesFetched = result.pagesFetched;
    } else {
      const result = await client.request("GET", endpoint, { params: requestParams, body, overrideGet: Boolean(body) });
      candidates = normalizeResponseData(result.data) ?? [];
    }

    if (customFields) candidates = applyCandidateApiFiltersClientSide(candidates, params);
    const beforeClientFilterCount = Array.isArray(candidates) ? candidates.length : 0;
    if (hasClientFilters(clientFilters)) candidates = applyCandidateClientFilters(candidates, clientFilters);
    if (customFields && !fetchAll && params.limit) candidates = candidates.slice(0, params.limit);

    return outputEnvelope({
      resource: "candidates",
      action,
      count: candidates.length,
      pagesFetched,
      filters: {
        api: params,
        apiSent: requestParams,
        customFields,
        clientSide: clientFilters,
        customFieldSearchMode: customFields ? "custom fields in body; URL filters applied client-side to match RecruitCRM/Postman behavior" : undefined,
        beforeClientFilterCount,
      },
      data: summarize("candidates", candidates),
      rateLimit: client.rateLimit,
    });
  }

  if (action === "get") {
    const slug = args[0] ?? getFlag(flags, ["candidate", "candidate-slug", "candidateSlug", "id"]);
    if (!slug) throw new CliError("candidates get requires a candidate slug or ID");
    const candidate = await client.request("GET", `/candidates/${slug}`);
    const data = { candidate: candidate.data };
    if (hasFlag(flags, ["include-notes", "includeNotes"])) {
      try {
        data.notes = normalizeResponseData((await client.request("GET", `/candidates/${slug}/notes`)).data) ?? [];
      } catch (error) {
        data.notesError = error.message;
      }
    }
    if (hasFlag(flags, ["include-activities", "includeActivities"])) {
      try {
        data.activities = normalizeResponseData((await client.request("GET", `/candidates/${slug}/activities`)).data) ?? [];
      } catch (error) {
        data.activitiesError = error.message;
      }
    }
    return outputEnvelope({ resource: "candidates", action, data, rateLimit: client.rateLimit });
  }

  if (action === "update") {
    const slug = args[0] ?? getFlag(flags, ["candidate", "candidate-slug", "candidateSlug", "id"]);
    if (!slug) throw new CliError("candidates update requires a candidate slug or ID");
    const payload = await readPayload(flags);
    if (!payload) throw new CliError("candidates update requires --data-json or --from-file");
    const result = await client.request("POST", `/candidates/${slug}`, { body: payload });
    return outputEnvelope({ resource: "candidates", action, data: result.data, rateLimit: client.rateLimit });
  }

  if (action === "create") {
    const payload = await readPayload(flags);
    if (!payload) throw new CliError("candidates create requires --data-json or --from-file");
    const result = await client.request("POST", "/candidates", { body: payload });
    return outputEnvelope({ resource: "candidates", action, data: summarize("candidates", result.data), rateLimit: client.rateLimit });
  }

  if (action === "delete") {
    const slug = args[0] ?? getFlag(flags, ["candidate", "candidate-slug", "candidateSlug", "id"]);
    if (!slug) throw new CliError("candidates delete requires a candidate slug or ID");
    await client.request("DELETE", `/candidates/${slug}`);
    return outputEnvelope({ resource: "candidates", action, deleted: true, id: slug, rateLimit: client.rateLimit });
  }

  if (["apply-to-job", "apply"].includes(action)) {
    const slug = args[0] ?? getFlag(flags, ["candidate", "candidate-slug", "candidateSlug"]);
    const job = getFlag(flags, ["job", "job-slug", "jobSlug"]);
    if (!slug || !job) throw new CliError("candidates apply-to-job requires candidate slug and --job");
    const params = { job_slug: job, updated_by: getFlag(flags, ["updated-by", "updatedBy"]) };
    const result = await client.request("POST", `/candidates/${slug}/apply`, { params, body: {} });
    return outputEnvelope({ resource: "candidates", action, data: result.data, rateLimit: client.rateLimit });
  }

  if (action === "add-to-job") {
    const candidateId = args[0] ?? getFlag(flags, ["candidate", "candidate-id", "candidateId"]);
    const jobId = getFlag(flags, ["job", "job-id", "jobId"]);
    if (!candidateId || !jobId) throw new CliError("candidates add-to-job requires candidate ID/slug and --job");
    const body = removeUndefined({
      candidate_id: candidateId,
      job_id: jobId,
      stage: getFlag(flags, ["stage"]),
    });
    const result = await client.request("POST", "/job_applications", { body });
    return outputEnvelope({ resource: "candidates", action, data: result.data, rateLimit: client.rateLimit });
  }

  if (action === "hiring-stages") {
    const slug = args[0] ?? getFlag(flags, ["candidate", "candidate-slug", "candidateSlug"]);
    if (!slug) throw new CliError("candidates hiring-stages requires a candidate slug");
    const result = await client.request("GET", `/candidates/${slug}/hiring-stages`);
    return outputEnvelope({ resource: "candidates", action, data: result.data, rateLimit: client.rateLimit });
  }

  if (action === "update-stage") {
    const slug = args[0] ?? getFlag(flags, ["candidate", "candidate-slug", "candidateSlug"]);
    const job = getFlag(flags, ["job", "job-slug", "jobSlug"]);
    const statusId = toNumber(getFlag(flags, ["status-id", "statusId"]), "status-id");
    if (!slug || !job || statusId === undefined) throw new CliError("candidates update-stage requires candidate slug, --job, and --status-id");
    const body = {
      status_id: statusId,
      remark: getFlag(flags, ["remark"]),
      stage_date: getFlag(flags, ["stage-date", "stageDate"]),
      updated_by: toNumber(getFlag(flags, ["updated-by", "updatedBy"]), "updated-by"),
    };
    const result = await client.request("POST", `/candidates/${slug}/hiring-stages/${job}`, { body: removeUndefined(body) });
    return outputEnvelope({ resource: "candidates", action, data: result.data, rateLimit: client.rateLimit });
  }

  throw new CliError(`Unknown candidates action: ${action}`);
}

async function handleContacts(client, action, args, flags) {
  if (["search", "search-all"].includes(action)) {
    const params = buildParams(flags, CONTACT_SEARCH_OPTIONS);
    const customFields = customFieldsFromFlags(flags);
    const body = customFields ? { custom_fields: customFields } : undefined;
    const endpoint = "/contacts/search";
    const fetchAll = action === "search-all" || hasFlag(flags, ["all"]);

    if (fetchAll) {
      const result = await fetchPages(client, endpoint, {
        params: { ...params, limit: params.limit ?? 100 },
        body,
        overrideGet: Boolean(body),
        maxPages: toNumber(getFlag(flags, ["max-pages", "maxPages"]), "max-pages"),
        delayMs: toNumber(getFlag(flags, ["delay-ms", "delayMs"], DEFAULT_DELAY_MS), "delay-ms"),
      });
      return outputEnvelope({ resource: "contacts", action, count: result.items.length, pagesFetched: result.pagesFetched, filters: { api: params, customFields }, data: summarize("contacts", result.items), rateLimit: client.rateLimit });
    }

    const result = await client.request("GET", endpoint, { params, body, overrideGet: Boolean(body) });
    const contacts = normalizeResponseData(result.data) ?? [];
    return outputEnvelope({ resource: "contacts", action, count: contacts.length, filters: { api: params, customFields }, data: summarize("contacts", contacts), rateLimit: client.rateLimit });
  }

  return handleGenericResource(client, "contacts", action, args, flags, CONTACT_SEARCH_OPTIONS);
}

async function handleGenericResource(client, resource, action, args, flags, listOptionMap = {}) {
  const endpoint = RESOURCE_ENDPOINTS[resource];
  if (!endpoint) throw new CliError(`Unknown resource: ${resource}`);

  if (action === "list") {
    const params = buildParams(flags, listOptionMap);
    if (flags.name !== undefined) params.name = flags.name;
    if (flags.status !== undefined) params.status = flags.status;
    if (flags.limit !== undefined && params.limit === undefined) params.limit = toNumber(flags.limit, "limit");
    if (flags.page !== undefined && params.page === undefined) params.page = toNumber(flags.page, "page");

    const fetchAll = hasFlag(flags, ["all"]);
    if (fetchAll) {
      const result = await fetchPages(client, `/${endpoint}`, {
        params: { ...params, limit: params.limit ?? 100 },
        maxPages: toNumber(getFlag(flags, ["max-pages", "maxPages"]), "max-pages"),
        delayMs: toNumber(getFlag(flags, ["delay-ms", "delayMs"], DEFAULT_DELAY_MS), "delay-ms"),
      });
      return outputEnvelope({ resource, action, count: result.items.length, pagesFetched: result.pagesFetched, filters: params, data: summarize(resource, result.items), rateLimit: client.rateLimit });
    }

    const result = await client.request("GET", `/${endpoint}`, { params });
    const items = normalizeResponseData(result.data);
    return outputEnvelope({ resource, action, count: Array.isArray(items) ? items.length : undefined, filters: params, data: summarize(resource, items), rateLimit: client.rateLimit });
  }

  if (action === "search") {
    const params = buildParams(flags, listOptionMap);
    const result = await client.request("GET", `/${endpoint}/search`, { params });
    const items = normalizeResponseData(result.data);
    return outputEnvelope({ resource, action, count: Array.isArray(items) ? items.length : undefined, filters: params, data: summarize(resource, items), rateLimit: client.rateLimit });
  }

  if (action === "get") {
    const id = args[0] ?? getFlag(flags, ["id", "slug"]);
    if (!id) throw new CliError(`${resource} get requires an ID or slug`);
    const result = await client.request("GET", `/${endpoint}/${id}`);
    return outputEnvelope({ resource, action, data: summarize(resource, result.data), rateLimit: client.rateLimit });
  }

  if (["create", "update"].includes(action)) {
    const id = action === "update" ? args[0] ?? getFlag(flags, ["id", "slug"]) : undefined;
    if (action === "update" && !id) throw new CliError(`${resource} update requires an ID or slug`);
    const payload = await readPayload(flags);
    if (!payload) throw new CliError(`${resource} ${action} requires --data-json or --from-file`);
    const path = action === "create" ? `/${endpoint}` : `/${endpoint}/${id}`;
    const result = await client.request("POST", path, { body: payload });
    return outputEnvelope({ resource, action, data: summarize(resource, result.data), rateLimit: client.rateLimit });
  }

  if (action === "delete") {
    const id = args[0] ?? getFlag(flags, ["id", "slug"]);
    if (!id) throw new CliError(`${resource} delete requires an ID or slug`);
    await client.request("DELETE", `/${endpoint}/${id}`);
    return outputEnvelope({ resource, action, deleted: true, id, rateLimit: client.rateLimit });
  }

  throw new CliError(`Unknown ${resource} action: ${action}`);
}

async function handleCustomFields(client, action, flags) {
  const result = await client.request("GET", "/custom-fields");
  const fields = normalizeResponseData(result.data) ?? [];
  const entity = getFlag(flags, ["entity"]);
  const filtered = entity ? fields.filter((field) => field.entity_type === entity) : fields;

  if (["map", "field-map", "getFieldMap"].includes(action)) {
    const map = Object.fromEntries(filtered.map((field) => [field.field_name, field.field_id]));
    return outputEnvelope({ resource: "custom-fields", action, count: Object.keys(map).length, data: map, rateLimit: client.rateLimit });
  }

  if (["list", "search"].includes(action)) {
    return outputEnvelope({ resource: "custom-fields", action, count: filtered.length, data: filtered, rateLimit: client.rateLimit });
  }

  throw new CliError(`Unknown custom-fields action: ${action}`);
}

async function handleRequest(client, args, flags) {
  const method = String(args[0] ?? getFlag(flags, ["method"], "GET")).toUpperCase();
  const endpoint = args[1] ?? getFlag(flags, ["endpoint", "path"]);
  if (!endpoint) throw new CliError("request requires METHOD and endpoint, for example: recruitcrm request GET /candidates?limit=1");
  const payload = await readPayload(flags);
  const result = await client.request(method, endpoint, { body: payload });
  return outputEnvelope({ resource: "request", action: method, data: result.data, rateLimit: client.rateLimit, url: result.url });
}

async function handleAuth(action, args, flags, context) {
  const subaction = args[0];

  if (action === "status") {
    const resolved = resolveApiKey(flags, context);
    return outputEnvelope({
      resource: "auth",
      action: "status",
      configured: Boolean(resolved.apiKey),
      source: resolved.source,
      configPath: CONFIG_PATH,
    });
  }

  if (action === "token" && subaction === "set") {
    const flagToken = getFlag(flags, ["api-key", "apiKey", "token"]);
    const stdinToken = flagToken ? "" : (await readStdin()).trim();
    const token = String(flagToken || process.env.RECRUIT_CRM_API_KEY || stdinToken || "").trim();

    if (!token) {
      throw new CliError(
        "No API key provided. Set RECRUIT_CRM_API_KEY or pipe the key into `recruitcrm auth token set`."
      );
    }

    const shouldValidate = !hasFlag(flags, ["no-validate", "noValidate"]);
    let validationRateLimit = null;
    if (shouldValidate) {
      const client = new RecruitCRMClient({
        apiKey: token,
        baseUrl: getFlag(flags, ["base-url", "baseUrl"], DEFAULT_BASE_URL),
      });
      await client.request("GET", "/candidates", { params: { limit: 1 } });
      validationRateLimit = client.rateLimit;
    }

    await writeConfig({
      ...context.config,
      apiKey: token,
      updatedAt: new Date().toISOString(),
    });

    return outputEnvelope({
      resource: "auth",
      action: "token set",
      configured: true,
      validated: shouldValidate,
      rateLimit: validationRateLimit,
      configPath: CONFIG_PATH,
    });
  }

  if (action === "token" && ["remove", "delete", "unset"].includes(subaction)) {
    const removed = await removeConfigToken();
    return outputEnvelope({
      resource: "auth",
      action: "token remove",
      removed,
      configPath: CONFIG_PATH,
    });
  }

  throw new CliError("Unknown auth command. Use `auth status`, `auth token set`, or `auth token remove`.");
}

async function handleUpgrade(flags) {
  const dryRun = hasFlag(flags, ["dry-run", "dryRun"]);
  const packageName = "@talentsourcer/recruitcrm-cli";
  const source = "talentsourcer-ai/recruitcrm-cli";
  const packageCommand = ["npm", ["install", "-g", `${packageName}@latest`]];
  const skillCommandArgs = ["skills", "add", source, "--skill", "recruitcrm", "-y"];

  if (hasFlag(flags, ["global", "g"])) skillCommandArgs.push("--global");
  const skillCommand = ["npx", skillCommandArgs];

  const commands = [];

  if (dryRun) {
    return outputEnvelope({
      resource: "upgrade",
      action: "upgrade",
      dryRun: true,
      packageCommand: commandToString(packageCommand),
      skillCommand: commandToString(skillCommand),
      skillsAction: "not-run",
    });
  }

  process.stderr.write(`Upgrading ${packageName}...\n`);
  commands.push(await runCommand(packageCommand[0], packageCommand[1]));

  let installSkills = false;
  let skillsAction = "skipped";
  if (hasFlag(flags, ["no-skills", "noSkills"])) {
    installSkills = false;
  } else if (hasFlag(flags, ["skills", "yes", "y"])) {
    installSkills = true;
  } else {
    installSkills = await promptYesNo("Update/reinstall the RecruitCRM agent skill now? This runs `npx skills add talentsourcer-ai/recruitcrm-cli --skill recruitcrm -y`. [y/N] ");
  }

  if (installSkills) {
    process.stderr.write("Updating RecruitCRM agent skill...\n");
    commands.push(await runCommand(skillCommand[0], skillCommand[1]));
    skillsAction = "updated";
  }

  return outputEnvelope({
    resource: "upgrade",
    action: "upgrade",
    packageName,
    packageAction: "updated",
    skillsAction,
    commands,
  });
}

function commandToString([command, args]) {
  return [command, ...args].join(" ");
}

async function promptYesNo(question) {
  if (!process.stdin.isTTY) return false;
  process.stderr.write(question);
  return new Promise((resolvePrompt) => {
    process.stdin.resume();
    process.stdin.setEncoding("utf8");
    process.stdin.once("data", (data) => {
      process.stdin.pause();
      resolvePrompt(["y", "yes"].includes(String(data).trim().toLowerCase()));
    });
  });
}

async function runCommand(command, args) {
  return new Promise((resolveCommand, rejectCommand) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk) => {
      const text = chunk.toString();
      stdout += text;
      process.stderr.write(text);
    });

    child.stderr.on("data", (chunk) => {
      const text = chunk.toString();
      stderr += text;
      process.stderr.write(text);
    });

    child.on("error", (error) => {
      rejectCommand(new CliError(`Failed to run ${command}: ${error.message}`));
    });

    child.on("close", (code) => {
      const result = {
        command: [command, ...args].join(" "),
        exitCode: code,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
      };

      if (code === 0) {
        resolveCommand(result);
      } else {
        rejectCommand(new CliError(`Command failed: ${result.command}`, code || 1, result));
      }
    });
  });
}

function removeUndefined(object) {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
}

function outputEnvelope(value) {
  return { success: true, schemaVersion: "recruitcrm-cli/v1", ...value };
}

function print(value, pretty) {
  process.stdout.write(`${JSON.stringify(value, null, pretty ? 2 : 0)}\n`);
}

function printHelp() {
  process.stdout.write(`RecruitCRM CLI

Usage:
  recruitcrm <resource> <action> [options]
  recruitcrm request <METHOD> <endpoint> [--data-json '{...}']
  recruitcrm auth status
  recruitcrm auth token set
  recruitcrm upgrade

Authentication:
  recruitcrm auth token set reads from RECRUIT_CRM_API_KEY or stdin and validates with GET /candidates?limit=1
  RECRUIT_CRM_API_KEY=... recruitcrm candidates search --country Philippines
  recruitcrm ... --api-key <key>

Common resources:
  candidates, contacts, companies, jobs, deals, placements, invoices, notes, meetings, tasks, hotlists, webhooks, custom-fields, call-logs

Common actions:
  list, search, search-all, get, create, update, delete

Candidate examples:
  recruitcrm candidates search --country Philippines --position Engineer --limit 20 --pretty
  recruitcrm candidates search-all --country Philippines --city Manila --skills-all React,TypeScript --max-pages 5
  recruitcrm candidates list --limit 25 --pretty
  recruitcrm candidates get <candidateSlug> --include-notes --include-activities --pretty
  recruitcrm candidates create --from-file .recruitcrm-agent/candidate.json
  recruitcrm candidates update <candidateSlug> --from-file candidate-update.json
  recruitcrm candidates apply-to-job <candidateSlug> --job <jobSlug>
  recruitcrm candidates add-to-job <candidateId> --job <jobId> --stage Applied

Contact examples:
  recruitcrm contacts search --company-slug <companySlug> --limit 50
  recruitcrm contacts create --data-json '{"first_name":"Ada","last_name":"Lovelace"}'

Generic examples:
  recruitcrm jobs list --status Open --limit 25
  recruitcrm deals search --limit 25
  recruitcrm placements list --limit 25
  recruitcrm companies get <companySlug> --pretty
  recruitcrm custom-fields map --entity candidate --pretty
  recruitcrm request GET /candidates?limit=1 --pretty

Auth examples:
  RECRUIT_CRM_API_KEY=... recruitcrm auth token set
  printf '%s' "$RECRUIT_CRM_API_KEY" | recruitcrm auth token set
  recruitcrm auth token set --no-validate
  recruitcrm auth status --pretty
  recruitcrm auth token remove

Upgrade examples:
  recruitcrm upgrade
  recruitcrm upgrade --yes
  recruitcrm upgrade --no-skills
  recruitcrm upgrade --dry-run --pretty

Options:
  --pretty                   Pretty-print JSON
  --api-key <key>            Overrides configured auth
  --base-url <url>           Overrides RecruitCRM API base URL; /v1 is added when omitted
  --no-validate              Skip auth token validation on auth token set
  --yes                      Upgrade package and reinstall skill without prompting
  --skills                   Reinstall/update skill after package upgrade without prompting
  --no-skills                Skip skill reinstall/update during upgrade
  --global                   Pass --global to skills.sh when reinstalling the skill
  --dry-run                  Show planned upgrade commands without running them
  --from-file <path>         JSON payload for create/update/request
  --data-json <json>         Inline JSON payload for create/update/request
  --all                      Fetch pages for list/search where supported
  --max-pages <n>            Stop pagination after n pages
  --delay-ms <n>             Delay between paginated requests, default ${DEFAULT_DELAY_MS}
  --custom-field <id:type:v> Repeatable RecruitCRM custom field filter
`);
}

async function main() {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  if (positionals.length === 0 || hasFlag(flags, ["help", "h"])) {
    printHelp();
    return;
  }

  const hadEnvBefore = process.env.RECRUIT_CRM_API_KEY !== undefined;
  const dotEnv = await loadDotEnv();
  const config = await readConfig();

  const pretty = hasFlag(flags, ["pretty"]);
  const resource = positionals[0];
  const action = positionals[1] ?? "list";
  const args = positionals.slice(2);
  const authContext = { dotEnv, config, hadEnvBefore };

  if (resource === "auth") {
    print(await handleAuth(action, args, flags, authContext), pretty);
    return;
  }

  if (resource === "upgrade") {
    print(await handleUpgrade(flags), pretty);
    return;
  }

  const resolvedAuth = resolveApiKey(flags, authContext);
  const client = new RecruitCRMClient({
    apiKey: resolvedAuth.apiKey,
    baseUrl: getFlag(flags, ["base-url", "baseUrl"], DEFAULT_BASE_URL),
  });

  let result;
  if (resource === "request") result = await handleRequest(client, positionals.slice(1), flags);
  else if (resource === "candidates") result = await handleCandidates(client, action, args, flags);
  else if (resource === "contacts") result = await handleContacts(client, action, args, flags);
  else if (["custom-fields", "customfields"].includes(resource)) result = await handleCustomFields(client, action, flags);
  else result = await handleGenericResource(client, resource, action, args, flags);

  print(result, pretty);
}

main().catch((error) => {
  const pretty = process.argv.includes("--pretty");
  const payload = {
    success: false,
    schemaVersion: "recruitcrm-cli/v1",
    error: {
      name: error.name || "Error",
      message: error.message || "Unknown error",
      status: error.status ?? null,
      details: error.details ?? null,
      rateLimit: error.rateLimit ?? null,
    },
  };
  print(payload, pretty);
  process.exitCode = error.statusCode || 1;
});
