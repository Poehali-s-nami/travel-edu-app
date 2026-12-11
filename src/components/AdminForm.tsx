"use client";

import { FormEvent, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  createUserWithEmailAndPassword,
  getIdToken,
  signInWithEmailAndPassword,
  signInWithCustomToken,
  signInWithRedirect,
  signOut,
  updateProfile,
  User
} from "firebase/auth";
import {
  addDoc,
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Firestore,
  type WriteBatch
} from "firebase/firestore";
import {
  Archive,
  BarChart3,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileSpreadsheet,
  FolderOpen,
  GraduationCap,
  LogIn,
  LogOut,
  KeyRound,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Trash2,
  UserCheck,
  Users,
  UserX,
  X
} from "lucide-react";
import {
  ADMIN_EMAIL,
  auth,
  createTemporaryAuth,
  db,
  googleProvider
} from "@/lib/firebase";
import { loginToFirebaseEmail, normalizeLogin } from "@/lib/access";
import { categoryKey, formatDate, normalizeCategory, uniqueSorted, videoFormat, videoFormats } from "@/lib/materials";
import { TrackInfoEditor } from "@/components/TrackInfoEditor";
import { CoverField } from "@/components/CoverField";
import { VideoSourceField } from "@/components/VideoSourceField";
import { PrivateTrackImport } from "@/components/PrivateTrackImport";
import { validVideoSource, videoSourceOf, type VideoSource } from "@/lib/video-reference";
import { courseAccessDate, courseAccessEnd, hasCurrentAccess } from "@/lib/access-expiry";
import { TrackPreview } from "@/components/TrackPreview";
import { TrackMaterialPicker } from "@/components/TrackMaterialPicker";
import { AdminListSearch, matchesAdminSearch } from "@/components/AdminListSearch";
import { TrainingGroupsWorkspace } from "@/components/TrainingGroupsWorkspace";
import { ProgramsWorkspace } from "@/components/ProgramsWorkspace";
import { ActivityWorkspace } from "@/components/ActivityWorkspace";
import { CrmImportJobStatus, useCrmImportJob } from "@/components/CrmImportJobStatus";
import { AUDIENCE_ROLES } from "@/lib/content-access";
import { syncD1Documents } from "@/lib/d1-admin-sync";
import {
  buildImportFileKey,
  checkpointMatchesFile,
  type ImportFileIdentity
} from "@/lib/import-resume";
import { UnsavedEditorProvider, useEditorDraft, useEditorNavigation } from "@/components/UnsavedEditor";
import type {
  ContentTab,
  ContentAudience,
  LearningTrack,
  Material,
  MaterialType,
  TrackInfoBlock,
  TrendingStamp
} from "@/types/material";
import type { AccessUser, TrainingRole } from "@/types/access-user";
import type { TrainingGroup } from "@/types/training-group";

const CRM_IMPORT_BATCH_SIZE = 12;
const CRM_IMPORT_REQUEST_SIZE = 1;
const CRM_BACKGROUND_IMPORT = process.env.NEXT_PUBLIC_CRM_BACKGROUND_IMPORT === "1";
const CRM_IMPORT_MAX_ATTEMPTS = 6;
const CRM_IMPORT_CHECKPOINT_KEY = "psn-hub-crm-import-checkpoint-v1";

function markCatalogChanged(batch: WriteBatch, firestore: Firestore) {
  batch.set(doc(firestore, "catalogMeta", "current"), {
    revision: crypto.randomUUID(),
    updatedAt: serverTimestamp()
  });
}
const PERSONAL_PASSWORD_PATTERN = /^(?=.*\p{L})(?=.*\d).{6,}$/u;
const TRAINING_ROLE_LABELS: Record<TrainingRole, string> = {
  HEAD: "Руководитель",
  MANAGER: "Менеджер",
  EMPLOYEE: "Сотрудник",
  PARTNER: "Партнёр",
  EXTERNAL: "Внешний",
  MANUAL_REVIEW: "Нужна проверка",
  ADMIN: "Администратор"
};

type AdminFormProps = {
  isAdmin: boolean;
  user: User | null;
  isOpen: boolean;
  onClose: () => void;
  topicOptions: Record<ContentTab, string[]>;
  formatOptions: string[];
  videoCategories: string[];
  materials: Material[];
  tracks: LearningTrack[];
};

type AddMode = "menu" | "webinar" | "knowledge" | "track" | "private-import";
type ArchiveMode = "webinars" | "knowledge" | "tracks";
type ArchiveFilter = "active" | "archived" | "all";

type ParsedImportUser = {
  crmId: string;
  login: string;
  loginSource?: "name_fallback" | "crm_login";
  displayName: string;
  office: string;
  officeIds: string[];
  offices: string[];
  officeLinks: Array<{ id: string; name: string; city: string }>;
  city: string;
  position: string;
  crmUserTypes: string[];
  email: string;
  phone: string;
  active: boolean;
  isBlocked: boolean;
};

type ImportPreview = {
  fileName: string;
  totalRows: number;
  isActiveUsersReport: boolean;
  validUsers: ParsedImportUser[];
  skippedMissing: number;
  skippedBlocked: number;
  duplicateIds: number;
  duplicateLogins: number;
  conflictingIds: number;
  officeLinks: number;
  blockedCrmIdsWithoutLogin: string[];
  usersForManualBinding: Array<{ crmId: string; displayName: string; crmUserTypes: string[]; isBlocked: boolean; conflictingAccess: boolean }>;
  nameFallbackCount: number;
};

type ImportConflict = {
  crmId: string;
  displayName: string;
  login: string;
  reason: string;
};

type ImportBatchResult = {
  message?: string;
  created?: number;
  updated?: number;
  skipped?: number;
  imported?: number;
  rotatedPasswords?: number;
  archivedWithoutLogin?: number;
  conflicts?: ImportConflict[];
  updatedGroupIds?: string[];
};

type ImportTotals = {
  created: number;
  updated: number;
  skipped: number;
  imported: number;
  rotatedPasswords: number;
  archivedWithoutLogin: number;
};

type ImportCheckpoint = {
  fileKey: string;
  fileName?: string;
  fileSize?: number;
  recordCount?: number;
  totalBatches: number;
  nextBatchIndex: number;
  nextRequestIndex?: number;
  result: ImportTotals;
  conflicts: ImportConflict[];
};

function readImportCheckpoint() {
  try {
    const raw = window.localStorage.getItem(CRM_IMPORT_CHECKPOINT_KEY);
    return raw ? JSON.parse(raw) as ImportCheckpoint : null;
  } catch {
    return null;
  }
}

function writeImportCheckpoint(checkpoint: ImportCheckpoint) {
  try {
    window.localStorage.setItem(CRM_IMPORT_CHECKPOINT_KEY, JSON.stringify(checkpoint));
  } catch {
    // The import can continue without resume support if browser storage is unavailable.
  }
}

function clearImportCheckpoint() {
  try {
    window.localStorage.removeItem(CRM_IMPORT_CHECKPOINT_KEY);
  } catch {
    // Nothing else is required when browser storage is unavailable.
  }
}

function waitForImportRetry(delayMs: number) {
  return new Promise<void>((resolve) => window.setTimeout(resolve, delayMs));
}

type ImportHistoryItem = {
  id: string;
  fileName: string;
  actor: string;
  imported: number;
  created: number;
  updated: number;
  rotatedPasswords?: number;
  skipped: number;
  archiveMissing: boolean;
  createdAt: Date;
};

const trendingStampOptions: TrendingStamp[] = [
  "Must read",
  "Полезно знать",
  "Горячий выпуск"
];

const initialMaterialForm = {
  audience: { mode: "everyone", roles: [], groupIds: [] } as ContentAudience,
  hiddenFromLibrary: false,
  title: "",
  description: "",
  type: "video" as MaterialType,
  url: "",
  testUrl: "",
  coverUrl: "",
  category: "",
  tags: "",
  format: "Вебинар",
  speakerName: "",
  speakerCompany: "",
  trendingStamp: "" as TrendingStamp | "",
  duration: 30
};

const initialTrackForm = {
  audience: { mode: "everyone", roles: [], groupIds: [] } as ContentAudience,
  infoBlocks: [] as TrackInfoBlock[],
  title: "",
  description: "",
  coverUrl: "",
  testUrl: "",
  tags: ""
};

const initialManualUserForm = {
  crmId: "",
  login: "",
  displayName: "",
  office: "",
  email: "",
  phone: "",
  trainingRole: "" as "" | "HEAD" | "MANAGER" | "EMPLOYEE" | "PARTNER" | "EXTERNAL",
  accessUntil: "",
  groupIds: [] as string[],
  accessCode: ""
};

function normalizeImportValue(value: unknown) {
  return String(value ?? "").normalize("NFKC").trim();
}

function normalizeImportHeader(value: unknown) {
  return normalizeLogin(normalizeImportValue(value)).replace(/[\s._()/-]+/g, "");
}

function getImportValue(
  record: Record<string, string>,
  aliases: string[]
) {
  for (const alias of aliases) {
    const value = record[normalizeImportHeader(alias)];
    if (value !== undefined && value.trim()) return value.trim();
  }

  return "";
}

function rowHasImportHeader(row: unknown[], aliases: string[]) {
  const normalizedRow = new Set(row.map(normalizeImportHeader));
  return aliases.some((alias) => normalizedRow.has(normalizeImportHeader(alias)));
}

function findImportHeaderRow(rows: unknown[][]) {
  const idAliases = ["id", "crm id", "user id", "ид", "код", "id пользователя"];
  const loginAliases = ["login", "username", "логин", "e-mail", "email", "почта"];
  const nameAliases = ["display name", "name", "фио", "пользователь", "сотрудник"];
  const headerIndex = rows.findIndex(
    (row) =>
      (rowHasImportHeader(row, idAliases) || rowHasImportHeader(row, nameAliases)) &&
      rowHasImportHeader(row, loginAliases)
  );

  return headerIndex >= 0 ? headerIndex : 0;
}

function isTruthyImportValue(value: string) {
  const normalized = normalizeLogin(value);
  return ["1", "да", "true", "yes", "y", "заблокирован", "blocked"].includes(
    normalized
  );
}

function buildImportPreview(fileName: string, rows: unknown[][]): ImportPreview {
  const headerRowIndex = findImportHeaderRow(rows);
  const headers = (rows[headerRowIndex] ?? []).map(normalizeImportHeader);
  const hasStableIds = headers.includes(normalizeImportHeader("ID пользователя"));
  const records = rows.slice(headerRowIndex + 1).map((values) =>
    Object.fromEntries(
      headers.map((header, index) => [
        header,
        normalizeImportValue(values[index])
      ])
    )
  );
  const nonEmptyRecords = records.filter((record) => Object.values(record).some(Boolean));
  const users: ParsedImportUser[] = nonEmptyRecords.map((record) => {
    const crmId = getImportValue(record, [
      "id",
      "crm id",
      "user id",
      "ид",
      "код",
      "id пользователя",
      "crm id пользователя",
      "crm_id"
    ]);
    const rawLogin = getImportValue(record, ["login", "username", "логин"]);
    const firstName = getImportValue(record, [
      "first name",
      "имя",
      "имя рус",
      "имя (рус.)"
    ]);
    const lastName = getImportValue(record, [
      "last name",
      "фамилия",
      "фамилия рус",
      "фамилия (рус)"
    ]);
    const displayName =
      getImportValue(record, ["display name", "name", "фио", "пользователь", "сотрудник"]) ||
      [firstName, lastName].filter(Boolean).join(" ");
    const email = getImportValue(record, ["email", "e-mail", "почта"]);
    const login = hasStableIds ? rawLogin : rawLogin || email || displayName;
    const blocked = getImportValue(record, ["blocked", "заблокирован"]);
    const crmAccess = getImportValue(record, ["Доступ в CRM"]);
    const isBlocked = (blocked ? isTruthyImportValue(blocked) : false) || crmAccess === "0";
    const office = getImportValue(record, ["название офиса", "офис", "office"]);
    const officeId = getImportValue(record, ["ID офиса"]);
    const city = getImportValue(record, ["Город офиса"]);
    const crmUserType = getImportValue(record, ["Тип пользователя"]);

    return {
      crmId,
      login,
      displayName: displayName || login,
      office,
      officeIds: officeId ? [officeId] : [],
      offices: office ? [office] : [],
      officeLinks: officeId || office ? [{ id: officeId, name: office, city }] : [],
      city,
      position: getImportValue(record, ["Должность"]),
      crmUserTypes: crmUserType ? [crmUserType] : [],
      email,
      phone: getImportValue(record, ["phone", "телефон"]),
      active: !isBlocked,
      isBlocked
    };
  });
  const idCounts = new Map<string, number>();
  const nameCounts = new Map<string, number>();
  const explicitLogins = new Set(users.map((user) => normalizeLogin(user.login)).filter(Boolean));
  const fallbackNames = nonEmptyRecords.map((record) => {
    const first = getImportValue(record, ["first name", "имя", "имя рус", "имя (рус.)"]);
    const last = getImportValue(record, ["last name", "фамилия", "фамилия рус", "фамилия (рус)"]);
    return first && last ? `${first} ${last}` : "";
  });
  users.forEach((user, index) => {
    if (user.crmId) idCounts.set(user.crmId, (idCounts.get(user.crmId) ?? 0) + 1);
    const name = normalizeLogin(fallbackNames[index]);
    if (name) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  });
  let nameFallbackCount = 0;
  if (hasStableIds) {
    users.forEach((user, index) => {
      const name = fallbackNames[index];
      const normalizedName = normalizeLogin(name);
      if (!user.login && user.crmId && name &&
          idCounts.get(user.crmId) === 1 &&
          nameCounts.get(normalizedName) === 1 &&
          !explicitLogins.has(normalizedName)) {
        user.login = name;
        user.loginSource = "name_fallback";
        nameFallbackCount += 1;
      }
    });
  }
  const validSourceUsers = users.filter((importUser) => importUser.login && (!hasStableIds || importUser.crmId));
  const grouped = new Map<string, ParsedImportUser>();
  const conflictingKeys = new Set<string>();
  const loginOwners = new Map<string, string>();
  let duplicateIds = 0;
  let duplicateLogins = 0;

  for (const importUser of validSourceUsers) {
    const normalizedId = importUser.crmId.trim() || `login:${normalizeLogin(importUser.login)}`;
    const normalizedLogin = normalizeLogin(importUser.login);
    const owner = loginOwners.get(normalizedLogin);
    if (owner && owner !== normalizedId) {
      conflictingKeys.add(owner);
      conflictingKeys.add(normalizedId);
      duplicateLogins += 1;
    } else {
      loginOwners.set(normalizedLogin, normalizedId);
    }
    const existing = grouped.get(normalizedId);
    if (existing) {
      duplicateIds += 1;
      if (normalizeLogin(existing.login) !== normalizedLogin ||
          normalizeLogin(existing.displayName) !== normalizeLogin(importUser.displayName) ||
          existing.isBlocked !== importUser.isBlocked) {
        conflictingKeys.add(normalizedId);
        continue;
      }
      for (const officeId of importUser.officeIds) {
        if (!existing.officeIds.includes(officeId)) existing.officeIds.push(officeId);
      }
      for (const office of importUser.offices) {
        if (!existing.offices.includes(office)) existing.offices.push(office);
      }
      for (const link of importUser.officeLinks) {
        if (!existing.officeLinks.some((item) => link.id ? item.id === link.id : item.name === link.name)) {
          existing.officeLinks.push(link);
        }
      }
      for (const userType of importUser.crmUserTypes) {
        if (!existing.crmUserTypes.includes(userType)) existing.crmUserTypes.push(userType);
      }
      continue;
    }
    grouped.set(normalizedId, importUser);
  }
  const validUsers = [...grouped].filter(([key]) => !conflictingKeys.has(key)).map(([, user]) => user);
  if (hasStableIds) {
    const matchedById = new Map(validUsers.map((user) => [user.crmId, user]));
    for (const row of users) {
      if (row.login || !row.crmId) continue;
      const matched = matchedById.get(row.crmId);
      if (!matched) continue;
      for (const type of row.crmUserTypes) {
        if (!matched.crmUserTypes.includes(type)) matched.crmUserTypes.push(type);
      }
    }
  }
  const importedIds = new Set(validUsers.map((user) => user.crmId));
  const manualGroups = new Map<string, { crmId: string; displayName: string; crmUserTypes: string[]; accessStates: Set<boolean> }>();
  for (const user of users) {
    if (!hasStableIds || !user.crmId || user.login || importedIds.has(user.crmId)) continue;
    const group = manualGroups.get(user.crmId) ?? {
      crmId: user.crmId, displayName: user.displayName, crmUserTypes: [], accessStates: new Set<boolean>()
    };
    group.accessStates.add(user.isBlocked);
    for (const value of user.crmUserTypes) {
      if (!group.crmUserTypes.includes(value)) group.crmUserTypes.push(value);
    }
    manualGroups.set(user.crmId, group);
  }
  const usersForManualBinding = [...manualGroups.values()].map((group) => ({
    crmId: group.crmId,
    displayName: group.displayName,
    crmUserTypes: group.crmUserTypes,
    isBlocked: group.accessStates.size === 1 && group.accessStates.has(true),
    conflictingAccess: group.accessStates.size > 1
  }));
  const blockedCrmIdsWithoutLogin = usersForManualBinding.filter((user) => user.isBlocked).map((user) => user.crmId);

  return {
    fileName,
    totalRows: users.length,
    isActiveUsersReport: hasStableIds,
    validUsers,
    skippedMissing: users.filter((importUser) => !importUser.login || (hasStableIds && !importUser.crmId))
      .length,
    skippedBlocked: validUsers.filter((importUser) => importUser.isBlocked).length,
    duplicateIds,
    duplicateLogins,
    conflictingIds: conflictingKeys.size,
    officeLinks: validUsers.reduce((count, user) => count + user.officeLinks.length, 0),
    blockedCrmIdsWithoutLogin,
    usersForManualBinding,
    nameFallbackCount
  };
}

export function AdminForm(props: AdminFormProps) {
  return <UnsavedEditorProvider><AdminWorkspace {...props} /></UnsavedEditorProvider>;
}

function AdminWorkspace({
  user,
  isAdmin,
  isOpen,
  onClose,
  topicOptions,
  formatOptions,
  videoCategories,
  materials,
  tracks
}: AdminFormProps) {
  const navigate = useEditorNavigation();
  const [loginEmail, setLoginEmail] = useState(ADMIN_EMAIL);
  const [loginPassword, setLoginPassword] = useState("");
  const [message, setMessage] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [section, setSection] = useState<"add" | "archive" | "users" | "groups" | "programs" | "activity">("add");
  const backgroundImport = useCrmImportJob(CRM_BACKGROUND_IMPORT && isAdmin ? user?.uid ?? null : null, isOpen && section === "users");
  const [addMode, setAddMode] = useState<AddMode>("menu");
  const [archiveMode, setArchiveMode] = useState<ArchiveMode>("webinars");
  const [archiveFilter, setArchiveFilter] = useState<ArchiveFilter>("active");
  const [selectedEntityId, setSelectedEntityId] = useState<string | null>(null);
  const [materialForm, setMaterialForm] = useState(initialMaterialForm);
  const [trackForm, setTrackForm] = useState(initialTrackForm);
  const [trackMaterialIds, setTrackMaterialIds] = useState<string[]>([]);
  const [accessUsers, setAccessUsers] = useState<AccessUser[]>([]);
  const [trainingGroups, setTrainingGroups] = useState<TrainingGroup[]>([]);
  const [manualUserForm, setManualUserForm] = useState(initialManualUserForm);
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [importFileIdentity, setImportFileIdentity] = useState<ImportFileIdentity | null>(null);
  const [importConflicts, setImportConflicts] = useState<ImportConflict[]>([]);
  const [importArchiveMissing, setImportArchiveMissing] = useState(false);
  const [importTemporaryPassword, setImportTemporaryPassword] = useState("");
  const [lastImport, setLastImport] = useState<ImportHistoryItem | null>(null);
  const needsAccessUsers = section === "users" || section === "groups" || section === "programs";

  useEffect(() => {
    if (!isOpen || !isAdmin || !db) {
      setAccessUsers([]);
      return;
    }
    if (!needsAccessUsers) return;

    return onSnapshot(
      collection(db, "accessUsers"),
      (snapshot) => {
        const toDate = (value: unknown) =>
          value instanceof Timestamp ? value.toDate() : undefined;

        setAccessUsers(
          snapshot.docs
            .map((userDoc) => {
              const data = userDoc.data();

              return {
                id: userDoc.id,
                crmId: data.trainingRole === "EXTERNAL" ? data.crmId || undefined : data.crmId ?? userDoc.id,
                crmStudent: data.crmStudent === true,
                accessExpiresAtMs: data.accessExpiresAtMs,
                login: data.login ?? "",
                normalizedLogin: data.normalizedLogin ?? "",
                displayName: data.displayName ?? data.login ?? "Пользователь",
                office: data.office ?? "",
                officeIds: Array.isArray(data.officeIds) ? data.officeIds : [],
                officeLinks: Array.isArray(data.officeLinks) ? data.officeLinks : [],
                groupIds: Array.isArray(data.groupIds) ? data.groupIds : [],
                email: data.email ?? "",
                phone: data.phone ?? "",
                role: data.role ?? "user",
                hubAdmin: data.hubAdmin === true,
                trainingRole: data.trainingRole,
                trainingRoleManual: data.trainingRoleManual === true,
                crmUserTypes: Array.isArray(data.crmUserTypes) ? data.crmUserTypes : [],
                active: data.active === true,
                archived: data.archived === true,
                manual: data.manual === true,
                source: data.source ?? "crm",
                passwordResetRequested: data.passwordResetRequested === true,
                claimState: data.claimState ?? "claimed",
                passwordPolicyVersion: Number(data.passwordPolicyVersion ?? 0),
                passwordChangedAt: toDate(data.passwordChangedAt),
                createdAt: toDate(data.createdAt) ?? new Date(),
                updatedAt: toDate(data.updatedAt),
                lastLoginAt: toDate(data.lastLoginAt)
              } as AccessUser;
            })
            .sort((a, b) => a.displayName.localeCompare(b.displayName, "ru"))
        );
      },
      (error) => {
        setAccessUsers([]);
        setMessage(
          error.code === "permission-denied"
            ? "Firestore отклонил доступ к пользователям. Проверьте права администратора."
            : `Не удалось загрузить пользователей: ${error.message}`
        );
      }
    );
  }, [isAdmin, isOpen, needsAccessUsers]);

  useEffect(() => {
    if (!isOpen || !isAdmin || !db) {
      setTrainingGroups([]);
      return;
    }
    return onSnapshot(collection(db, "trainingGroups"), (snapshot) => {
      setTrainingGroups(snapshot.docs.map((item) => {
        const data = item.data();
        return {
          id: item.id,
          name: String(data.name ?? "Группа"),
          kind: data.kind === "office" ? "office" : "manual",
          officeId: typeof data.officeId === "string" ? data.officeId : undefined,
          trackIds: Array.isArray(data.trackIds) ? data.trackIds : [],
          materialIds: Array.isArray(data.materialIds) ? data.materialIds : [],
          archived: data.archived === true
        };
      }));
    }, (error) => setMessage(`Не удалось загрузить группы: ${error.message}`));
  }, [isAdmin, isOpen]);

  useEffect(() => {
    if (!isOpen || !isAdmin || !db) {
      setLastImport(null);
      return;
    }

    return onSnapshot(
      query(collection(db, "importHistory"), orderBy("createdAt", "desc"), limit(1)),
      (snapshot) => {
        const latest = snapshot.docs[0];

        if (!latest) {
          setLastImport(null);
          return;
        }

        const data = latest.data();
        const createdAt =
          data.createdAt instanceof Timestamp ? data.createdAt.toDate() : new Date();

        setLastImport({
          id: latest.id,
          fileName: data.fileName ?? "",
          actor: data.actor ?? "",
          imported: Number(data.imported ?? 0),
          created: Number(data.created ?? 0),
          updated: Number(data.updated ?? 0),
          rotatedPasswords: Number(data.rotatedPasswords ?? 0),
          skipped: Number(data.skipped ?? 0),
          archiveMissing: data.archiveMissing === true,
          createdAt
        });
      },
      () => setLastImport(null)
    );
  }, [isAdmin, isOpen]);

  const allTopicOptions = useMemo(() => {
    const options = new Map<string, string>();
    for (const value of [...videoCategories, ...materials.flatMap((material) => material.category), ...topicOptions.knowledge]) {
      const name = normalizeCategory(value);
      if (name && !options.has(categoryKey(name))) options.set(categoryKey(name), name);
    }
    return uniqueSorted([...options.values()]);
  }, [materials, topicOptions, videoCategories]);

  async function addVideoCategory(input: string): Promise<string | null> {
    const name = normalizeCategory(input);
    if (!name || !db || !isAdmin) return null;
    const existing = allTopicOptions.find((item) => categoryKey(item) === categoryKey(name));
    if (existing) return existing;
    try {
      const categoryRef = doc(db, "videoCategories", encodeURIComponent(categoryKey(name)));
      const categoryDoc = await getDoc(categoryRef);
      if (categoryDoc.exists()) return String(categoryDoc.data().name ?? name);
      await setDoc(categoryRef, { name });
      return name;
    } catch {
      setMessage("Не удалось добавить категорию. Проверьте права Firestore.");
      return null;
    }
  }

  const formatDatalist = useMemo(
    () =>
      uniqueSorted([
        "PDF",
        "Документ",
        "Презентация",
        "Таблица",
        ...formatOptions
      ]),
    [formatOptions]
  );

  if (!isOpen) {
    return null;
  }

  async function handleEmailLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!auth) {
      setMessage("Firebase не настроен для входа.");
      return;
    }

    setIsSubmitting(true);
    setMessage("");

    try {
      await signInWithEmailAndPassword(auth, loginEmail.trim(), loginPassword);
      setMessage("Вход выполнен.");
    } catch {
      setMessage("Не удалось войти. Проверьте почту и пароль.");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleGoogleLogin() {
    if (!auth) {
      setMessage("Firebase не настроен для входа.");
      return;
    }

    try {
      window.sessionStorage.setItem("travelEduAdminLogin", "1");
      await signInWithRedirect(auth, googleProvider);
    } catch {
      setMessage("Google-вход не открылся. Используйте вход по почте.");
    }
  }

  async function handleLogout() {
    if (!auth) {
      return;
    }

    await signOut(auth);
    setMessage("");
  }

  function chooseAddMode(mode: Exclude<AddMode, "menu">) {
    setAddMode(mode);
    setMessage("");

    if (mode === "webinar") {
      setMaterialForm({
        ...initialMaterialForm,
        type: "video",
        format: "Вебинар"
      });
    }

    if (mode === "knowledge") {
      setMaterialForm({
        ...initialMaterialForm,
        type: "file",
        format: "PDF"
      });
    }

    if (mode === "track") {
      setTrackForm(initialTrackForm);
      setTrackMaterialIds([]);
    }
  }

  async function handleMaterialSubmit() {

    if (!isAdmin || !db) {
      setMessage("Доступ разрешен только администратору.");
      return false;
    }

    const tab = addMode === "webinar" ? "webinars" : "knowledge";

    setIsSubmitting(true);
    setMessage("");

    try {
      const batch = writeBatch(db);
      const materialRef = doc(collection(db, "materials"));
      batch.set(materialRef, {
        audience: materialForm.audience,
        title: materialForm.title.trim(),
        hiddenFromLibrary: materialForm.hiddenFromLibrary,
        description: materialForm.description.trim(),
        type: tab === "webinars" ? "video" : materialForm.type,
        url: materialForm.url.trim(),
        testUrl: materialForm.testUrl.trim(),
        coverUrl: materialForm.coverUrl.trim(),
        category: splitCategories(materialForm.category, allTopicOptions),
        tags: splitList(materialForm.tags),
        format: materialForm.format.trim(),
        author: {
          name: tab === "webinars" ? materialForm.speakerName.trim() : "",
          company: tab === "webinars" ? materialForm.speakerCompany.trim() : ""
        },
        duration: Number(materialForm.duration),
        trendingStamp:
          tab === "webinars" ? materialForm.trendingStamp || null : null,
        views: 0,
        tab,
        archived: false,
        createdAt: serverTimestamp()
      });
      markCatalogChanged(batch, db);
      await batch.commit();

      try {
        await syncD1Documents(user, [{ collection: "materials", id: materialRef.id }]);
        setMessage("Материал добавлен.");
      } catch (error) {
        console.warn("D1 material synchronization failed:", error);
        setMessage("Материал добавлен в Firestore, но D1 не обновился. Повторите сохранение перед публикацией.");
      }

      setMaterialForm({
        ...initialMaterialForm,
        type: tab === "webinars" ? "video" : "file",
        format: tab === "webinars" ? "Вебинар" : "PDF"
      });
      return true;
    } catch {
      setMessage("Не удалось сохранить материал. Проверьте права Firestore.");
      return false;
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleTrackSubmit() {

    if (!isAdmin || !db) {
      setMessage("Доступ разрешен только администратору.");
      return false;
    }

    setIsSubmitting(true);
    setMessage("");

    try {
      const batch = writeBatch(db);
      const trackRef = doc(collection(db, "tracks"));
      batch.set(trackRef, {
        audience: trackForm.audience,
        title: trackForm.title.trim(),
        description: trackForm.description.trim(),
        coverUrl: trackForm.coverUrl.trim(),
        testUrl: trackForm.testUrl.trim(),
        tags: splitList(trackForm.tags),
        materialIds: trackMaterialIds,
        infoBlocks: trackForm.infoBlocks,
        archived: false,
        createdAt: serverTimestamp()
      });
      markCatalogChanged(batch, db);
      await batch.commit();

      try {
        await syncD1Documents(user, [{ collection: "tracks", id: trackRef.id }]);
        setMessage("Обучающий трек добавлен.");
      } catch (error) {
        console.warn("D1 track synchronization failed:", error);
        setMessage("Трек добавлен в Firestore, но D1 не обновился. Повторите сохранение перед публикацией.");
      }

      setTrackForm(initialTrackForm);
      setTrackMaterialIds([]);
      return true;
    } catch {
      setMessage("Не удалось сохранить трек. Проверьте права Firestore.");
      return false;
    } finally {
      setIsSubmitting(false);
    }
  }

  async function updateMaterial(id: string, payload: Partial<Material>) {
    if (!db) {
      return false;
    }

    try {
      const materialRef = doc(db, "materials", id);
      const materialSnapshot = await getDoc(materialRef);
      const batch = writeBatch(db);

      if (materialSnapshot.exists()) {
        const { author, ...fields } = payload;
        batch.update(materialRef, {
          ...fields,
          ...(author ? { "author.name": author.name, "author.company": author.company ?? "" } : {})
        });
      } else {
        const source = materials.find((material) => material.id === id);

        if (!source) {
          throw new Error(`Material ${id} was not found`);
        }

        batch.set(materialRef, {
          title: source.title,
          description: source.description,
          type: source.type,
          hiddenFromLibrary: source.hiddenFromLibrary ?? false,
          url: source.url,
          testUrl: source.testUrl ?? "",
          coverUrl: source.coverUrl ?? "",
          category: source.category,
          tags: source.tags ?? [],
          format: source.format,
          author: {
            name: source.author.name,
            company: source.author.company ?? ""
          },
          duration: source.duration,
          createdAt: source.createdAt,
          tab: source.tab,
          archived: Boolean(source.archived),
          trendingStamp: source.trendingStamp ?? null,
          views: Number(source.views ?? 0),
          ...payload
        });
      }

      markCatalogChanged(batch, db);
      await batch.commit();
      try {
        await syncD1Documents(user, [{ collection: "materials", id }]);
        setMessage("Материал обновлен.");
      } catch (error) {
        console.warn("D1 material synchronization failed:", error);
        setMessage("Материал обновлен в Firestore, но D1 не обновился. Повторите сохранение перед публикацией.");
      }
      return true;
    } catch (error) {
      console.error("Failed to update material:", error);
      setMessage("Не удалось обновить материал. Проверьте права Firestore.");
      return false;
    }
  }

  async function updateTrack(id: string, payload: Partial<LearningTrack>) {
    if (!db) {
      return false;
    }

    try {
      const trackRef = doc(db, "tracks", id);
      const trackSnapshot = await getDoc(trackRef);
      const batch = writeBatch(db);

      if (trackSnapshot.exists()) {
        batch.update(trackRef, payload);
      } else {
        const source = tracks.find((track) => track.id === id);

        if (!source) {
          throw new Error(`Track ${id} was not found`);
        }

        batch.set(trackRef, {
          title: source.title,
          description: source.description,
          materialIds: source.materialIds,
          infoBlocks: source.infoBlocks ?? [],
          tags: source.tags ?? [],
          coverUrl: source.coverUrl ?? "",
          testUrl: source.testUrl ?? "",
          createdAt: source.createdAt,
          archived: Boolean(source.archived),
          ...payload
        });
      }

      markCatalogChanged(batch, db);
      await batch.commit();
      try {
        await syncD1Documents(user, [{ collection: "tracks", id }]);
        setMessage("Трек обновлен.");
      } catch (error) {
        console.warn("D1 track synchronization failed:", error);
        setMessage("Трек обновлен в Firestore, но D1 не обновился. Повторите сохранение перед публикацией.");
      }
      return true;
    } catch (error) {
      console.error("Failed to update track:", error);
      setMessage("Не удалось обновить трек. Проверьте права Firestore.");
      return false;
    }
  }

  async function deleteEntity(collectionName: "materials" | "tracks", id: string) {
    if (!db) {
      return;
    }

    const batch = writeBatch(db);
    batch.delete(doc(db, collectionName, id));
    markCatalogChanged(batch, db);
    await batch.commit();
    try {
      await syncD1Documents(user, [{ collection: collectionName, id }]);
      setMessage("Запись удалена.");
    } catch (error) {
      console.warn("D1 deletion synchronization failed:", error);
      setMessage("Запись удалена из Firestore, но осталась в D1. Не переключайте production до повторной синхронизации.");
    }
  }

  async function updateAccessUser(
    id: string,
    payload: Partial<AccessUser>
  ) {
    if (!db || !isAdmin) {
      return;
    }

    try {
      await updateDoc(doc(db, "accessUsers", id), {
        ...payload,
        updatedAt: serverTimestamp()
      });
      setMessage("Данные пользователя обновлены.");
    } catch (error) {
      console.error("Failed to update access user:", error);
      setMessage("Не удалось обновить пользователя. Проверьте правила Firestore.");
    }
  }

  async function handleManualUserSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!db || !isAdmin) {
      setMessage("Доступ разрешен только администратору.");
      return;
    }

    const external = manualUserForm.trainingRole === "EXTERNAL";
    const expiresAt = courseAccessEnd(manualUserForm.accessUntil);
    const crmId = manualUserForm.crmId.trim();
    const crmStudent = external && Boolean(crmId);
    const login = manualUserForm.login.trim() || manualUserForm.displayName.trim();
    const displayName = manualUserForm.displayName.trim() || login;
    const accessCode = manualUserForm.accessCode.trim();

    if ((!external && !crmId) || !login || !manualUserForm.trainingRole || !PERSONAL_PASSWORD_PATTERN.test(accessCode)) {
      setMessage(
        external ? "Проверьте логин и первоначальный пароль: минимум 6 символов, буква и цифра."
          : "Заполните CRM ID, логин/ФИО, учебную роль и первоначальный пароль: минимум 6 символов, буква и цифра."
      );
      return;
    }
    if (external && (!manualUserForm.login.trim() || !manualUserForm.displayName.trim() ||
        !manualUserForm.email.trim() || ((!crmStudent || manualUserForm.accessUntil) && !(expiresAt > Date.now())))) {
      setMessage("Для внешнего ученика заполните логин и контактные данные. Без CRM ID укажите действующий срок доступа.");
      return;
    }
    if (crmStudent && /^0+$/.test(crmId)) {
      setMessage("Укажите настоящий CRM ID студента или оставьте поле пустым.");
      return;
    }
    if (manualUserForm.groupIds.some((id) => !trainingGroups.some((group) => group.id === id && !group.archived))) {
      setMessage("Одна из выбранных групп больше не доступна. Обновите выбор.");
      return;
    }

    const temporary = createTemporaryAuth();
    setIsSubmitting(true);
    setMessage("");

    try {
      if (crmStudent) {
        const linked = await getDocs(query(collection(db, "accessUsers"), where("crmId", "==", crmId), limit(1)));
        if (!linked.empty) {
          setMessage("Этот CRM ID уже связан с аккаунтом. Откройте существующую карточку пользователя.");
          return;
        }
      }
      const authEmail = await loginToFirebaseEmail(login);
      const credential = await createUserWithEmailAndPassword(
        temporary.auth,
        authEmail,
        accessCode
      );

      if (displayName) {
        await updateProfile(credential.user, { displayName });
      }

      await setDoc(
        doc(db, "accessUsers", credential.user.uid),
        {
          ...(crmId ? { crmId } : {}),
          ...(external ? { crmStudent, accessExpiresAtMs: Number.isFinite(expiresAt) ? expiresAt : null } : {}),
          login,
          normalizedLogin: normalizeLogin(login),
          displayName,
          office: external ? "" : manualUserForm.office.trim(),
          groupIds: manualUserForm.groupIds,
          email: manualUserForm.email.trim(),
          phone: external ? "" : manualUserForm.phone.trim(),
          role: "user",
          trainingRole: manualUserForm.trainingRole,
          trainingRoleManual: true,
          active: true,
          archived: false,
          manual: true,
          source: "manual",
          passwordResetRequested: true,
          passwordPolicyVersion: 1,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        },
        { merge: true }
      );

      setManualUserForm(initialManualUserForm);
      setMessage(
        "Пользователь добавлен. При первом входе он обязательно создаст личный пароль; следующие импорты его не изменят."
      );

    } catch (error) {
      console.error("Failed to create manual access user:", error);
      setMessage(
        "Не удалось добавить пользователя. Проверьте, не существует ли уже такой логин, и включен ли Email/Password вход в Firebase."
      );
    } finally {
      await temporary.dispose().catch(() => undefined);
      setIsSubmitting(false);
    }
  }

  async function handleImportFile(file: File | null) {
    if (!file) {
      return;
    }

    setMessage("");
    setImportPreview(null);
    setImportFileIdentity(null);
    setImportConflicts([]);

    try {
      const xlsx = await import("xlsx");
      const workbook = xlsx.read(await file.arrayBuffer(), {
        type: "array",
        cellDates: false,
        raw: false
      });
      const worksheet = workbook.Sheets[workbook.SheetNames[0]];
      const rows = xlsx.utils.sheet_to_json<unknown[]>(worksheet, {
        header: 1,
        defval: "",
        raw: false
      });

      const preview = buildImportPreview(file.name, rows);
      const logicalContents = {
        users: preview.validUsers,
        blockedCrmIdsWithoutLogin: preview.blockedCrmIdsWithoutLogin,
        isActiveUsersReport: preview.isActiveUsersReport
      };
      const identity: ImportFileIdentity = {
        fileKey: buildImportFileKey(logicalContents, preview.validUsers.length),
        fileName: file.name,
        fileSize: file.size,
        recordCount: preview.validUsers.length
      };
      setImportPreview(preview);
      setImportFileIdentity(identity);
      setImportArchiveMissing(false);
      setImportTemporaryPassword("");

      const checkpoint = readImportCheckpoint();
      const totalBatches = Math.ceil(preview.validUsers.length / CRM_IMPORT_BATCH_SIZE);
      if (
        checkpoint &&
        checkpointMatchesFile(checkpoint, identity) &&
        checkpoint.totalBatches === totalBatches &&
        checkpoint.nextBatchIndex >= 0 &&
        checkpoint.nextBatchIndex <= totalBatches
      ) {
        setMessage(
          `Найдена сохранённая точка импорта. Уже подтверждено: ${checkpoint.result.imported} пользователей. После ввода того же временного пароля импорт продолжится с места остановки.`
        );
      }
    } catch (error) {
      console.error("Failed to parse CRM import file:", error);
      setMessage("Не удалось прочитать Excel-файл. Проверьте, что это .xlsx выгрузка CRM.");
    }
  }

  async function handleWebImportSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!user || !isAdmin || !importPreview || !importFileIdentity) {
      setMessage("Для импорта нужно войти под администратором и выбрать файл.");
      return;
    }

    if (!PERSONAL_PASSWORD_PATTERN.test(importTemporaryPassword) ||
        importTemporaryPassword.length > 128) {
      setMessage("Задайте общий временный пароль: минимум 6 символов, буква и цифра.");
      return;
    }

    if (CRM_BACKGROUND_IMPORT) {
      if (backgroundImport.active || backgroundImport.busy) {
        setMessage("Сначала завершите текущий фоновый импорт.");
        return;
      }
      const archiveMissing = importArchiveMissing && !importPreview.isActiveUsersReport;
      const confirmation = archiveMissing
        ? `Поставить в очередь ${importPreview.validUsers.length} записей и архивировать отсутствующих? Продолжайте только с полной CRM-выгрузкой.`
        : `Поставить в очередь ${importPreview.validUsers.length} записей без архивации отсутствующих в файле?`;
      if (!window.confirm(confirmation)) return;
      const accepted = await backgroundImport.start(importFileIdentity.fileKey, importPreview.validUsers, importTemporaryPassword, {
        archiveMissing, fullExportConfirmed: archiveMissing,
        blockedCrmIdsWithoutLogin: importPreview.blockedCrmIdsWithoutLogin,
      });
      if (accepted) {
        setImportTemporaryPassword("");
        setMessage("Фоновое задание сохранено. Вкладку можно закрыть; результат будет в разделе «Пользователи».");
      }
      return;
    }

    if (
      importArchiveMissing && !importPreview.isActiveUsersReport &&
      !window.confirm(
        "Вы включили архивацию пользователей, которых нет в файле. Продолжайте только если это полная CRM-выгрузка, а не тестовая выборка."
      )
    ) {
      return;
    }

    const batches: ParsedImportUser[][] = [];
    for (
      let index = 0;
      index < importPreview.validUsers.length;
      index += CRM_IMPORT_BATCH_SIZE
    ) {
      batches.push(importPreview.validUsers.slice(index, index + CRM_IMPORT_BATCH_SIZE));
    }

    const initialResult: ImportTotals = {
      created: 0,
      updated: 0,
      skipped:
        importPreview.skippedMissing +
        importPreview.duplicateLogins +
        importPreview.conflictingIds,
      imported: 0,
      rotatedPasswords: 0,
      archivedWithoutLogin: 0
    };
    let checkpoint = readImportCheckpoint();
    let canResume = Boolean(
      checkpoint &&
      checkpointMatchesFile(checkpoint, importFileIdentity) &&
      checkpoint.totalBatches === batches.length &&
      checkpoint.nextBatchIndex >= 0 &&
      checkpoint.nextBatchIndex <= batches.length
    );

    if (!canResume) {
      checkpoint = null;
    }

    if (
      canResume && checkpoint &&
      !window.confirm(
        `Найден незавершённый импорт этого файла. Подтверждено пользователей: ${checkpoint.result.imported}. Нажмите «ОК», чтобы продолжить с сохранённого места, или «Отмена», чтобы начать заново. Для продолжения укажите тот же временный пароль.`
      )
    ) {
      clearImportCheckpoint();
      checkpoint = null;
      canResume = false;
    }

    const startBatchIndex = canResume && checkpoint ? checkpoint.nextBatchIndex : 0;
    if (
      !window.confirm(
        `Подтвердите обработку ${importPreview.validUsers.length} записей${startBatchIndex ? ` с партии ${startBatchIndex + 1} из ${batches.length}` : ""}. Новые пользователи получат общий временный пароль. У импортированных сотрудников, которые ещё не установили личный пароль, прежний временный пароль заменится новым. Личные пароли, пароли после сброса администратором, пароли ручных аккаунтов и прогресс сохранятся.`
      )
    ) {
      return;
    }

    setIsSubmitting(true);
    setMessage("");
    setImportConflicts(checkpoint?.conflicts ?? []);

    try {
      const result: ImportTotals = checkpoint?.result ?? initialResult;
      const conflicts: ImportConflict[] = checkpoint?.conflicts ?? [];
      let d1SyncWarning = false;

      for (let batchIndex = startBatchIndex; batchIndex < batches.length; batchIndex += 1) {
        const batch = batches[batchIndex];
        const requestBatches: ParsedImportUser[][] = [];
        for (let index = 0; index < batch.length; index += CRM_IMPORT_REQUEST_SIZE) {
          requestBatches.push(batch.slice(index, index + CRM_IMPORT_REQUEST_SIZE));
        }

        const startRequestIndex = batchIndex === startBatchIndex
          ? checkpoint?.nextRequestIndex ?? 0
          : 0;
        for (
          let requestIndex = startRequestIndex;
          requestIndex < requestBatches.length;
          requestIndex += 1
        ) {
          const requestBatch = requestBatches[requestIndex];
          const confirmedImportedBeforeRequest = result.imported;
          const isFinalRequest =
            batchIndex === batches.length - 1 &&
            requestIndex === requestBatches.length - 1;
          let batchResult: ImportBatchResult | null = null;

          for (let attempt = 1; attempt <= CRM_IMPORT_MAX_ATTEMPTS; attempt += 1) {
            setMessage(
              `Импорт пользователей: партия ${batchIndex + 1} из ${batches.length}, этап ${requestIndex + 1} из ${requestBatches.length}${attempt > 1 ? `, повтор ${attempt} из ${CRM_IMPORT_MAX_ATTEMPTS}` : ""}.`
            );

            let response: Response;
            try {
              response = await fetch("/api/admin/import-users", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  idToken: await user.getIdToken(attempt > 1),
                  temporaryPassword: importTemporaryPassword,
                  blockedCrmIdsWithoutLogin: isFinalRequest
                    ? importPreview.blockedCrmIdsWithoutLogin
                    : undefined,
                  archiveMissing: !importPreview.isActiveUsersReport && importArchiveMissing && isFinalRequest,
                  allCrmIds:
                    !importPreview.isActiveUsersReport && importArchiveMissing && isFinalRequest
                      ? importPreview.validUsers
                          .map((importUser) => importUser.crmId)
                          .filter(Boolean)
                      : undefined,
                  allUserKeys:
                    !importPreview.isActiveUsersReport && importArchiveMissing && isFinalRequest
                      ? Array.from(
                          new Set(
                            importPreview.validUsers.flatMap((importUser) => [
                              importUser.crmId.trim()
                                ? `crm:${importUser.crmId.trim()}`
                                : "",
                              `login:${normalizeLogin(importUser.login)}`,
                            ]).filter(Boolean)
                          )
                        )
                      : undefined,
                  users: requestBatch
                })
              });
            } catch {
              if (attempt === CRM_IMPORT_MAX_ATTEMPTS) {
                throw new Error(
                  `Импорт остановлен на партии ${batchIndex + 1} из ${batches.length}: сервер недоступен после ${CRM_IMPORT_MAX_ATTEMPTS} попыток. Уже подтверждено: ${confirmedImportedBeforeRequest} пользователей. Точка продолжения сохранена.`
                );
              }
              await waitForImportRetry(1500 * attempt);
              continue;
            }

            const responseText = await response.text();
            try {
              batchResult = JSON.parse(responseText) as ImportBatchResult;
            } catch {
              batchResult = null;
            }

            if (response.ok && batchResult) {
              break;
            }

            const isTemporaryFailure =
              !batchResult ||
              response.status === 408 ||
              response.status === 425 ||
              response.status === 429 ||
              response.status >= 500;

            if (!isTemporaryFailure || attempt === CRM_IMPORT_MAX_ATTEMPTS) {
              const responseKind = batchResult
                ? batchResult.message ?? "Не удалось выполнить импорт."
                : `сервер вернул HTML или другой некорректный ответ (HTTP ${response.status})`;
              throw new Error(
                `Импорт остановлен на партии ${batchIndex + 1} из ${batches.length}: ${responseKind} Уже подтверждено: ${confirmedImportedBeforeRequest} пользователей. Точка продолжения сохранена.`
              );
            }

            await waitForImportRetry(1500 * attempt);
          }

          if (!batchResult) {
            throw new Error(
              `Импорт остановлен на партии ${batchIndex + 1} из ${batches.length}. Точка продолжения сохранена.`
            );
          }

          if (batchResult.updatedGroupIds?.length) {
            try {
              await syncD1Documents(user, batchResult.updatedGroupIds.map((id) => ({
                collection: "trainingGroups" as const,
                id
              })));
            } catch (error) {
              d1SyncWarning = true;
              console.warn("D1 office group synchronization failed:", error);
            }
          }

          result.created += batchResult.created ?? 0;
          result.updated += batchResult.updated ?? 0;
          result.skipped += batchResult.skipped ?? 0;
          result.imported += batchResult.imported ?? 0;
          result.rotatedPasswords += batchResult.rotatedPasswords ?? 0;
          result.archivedWithoutLogin += batchResult.archivedWithoutLogin ?? 0;
          conflicts.push(...(batchResult.conflicts ?? []));

          const requestCompletedBatch = requestIndex + 1 >= requestBatches.length;
          writeImportCheckpoint({
            fileKey: importFileIdentity.fileKey,
            fileName: importFileIdentity.fileName,
            fileSize: importFileIdentity.fileSize,
            recordCount: importFileIdentity.recordCount,
            totalBatches: batches.length,
            nextBatchIndex: requestCompletedBatch ? batchIndex + 1 : batchIndex,
            nextRequestIndex: requestCompletedBatch ? 0 : requestIndex + 1,
            result,
            conflicts
          });
        }
      }

      clearImportCheckpoint();
      setImportConflicts(conflicts);
      setMessage(
        `Импорт завершен. Импортировано: ${result.imported ?? 0}, создано: ${
          result.created ?? 0
        }, обновлено: ${result.updated ?? 0}, временных паролей заменено: ${result.rotatedPasswords}, архивировано по ID без логина: ${result.archivedWithoutLogin}, пропущено: ${result.skipped ?? 0}. Конфликтных аккаунтов для ручной проверки: ${conflicts.length}.${
          d1SyncWarning ? " Некоторые офисные группы не синхронизированы с D1; повторите импорт перед переключением production." : ""
        }`
      );
      setImportTemporaryPassword("");
      try {
        if (db) {
          await addDoc(collection(db, "importHistory"), {
            fileName: importPreview.fileName,
            actor: user.email ?? "",
            imported: result.imported ?? 0,
            created: result.created ?? 0,
            updated: result.updated ?? 0,
            rotatedPasswords: result.rotatedPasswords,
            skipped: result.skipped ?? 0,
            archiveMissing: !importPreview.isActiveUsersReport && importArchiveMissing,
            createdAt: serverTimestamp()
          });
        }
      } catch (historyError) {
        console.warn("CRM import history was not saved:", historyError);
      }
    } catch (error) {
      console.warn("Web CRM import failed:", error);
      setMessage(
        error instanceof Error
          ? error.message
          : "Не удалось выполнить импорт пользователей."
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  function toggleTrackMaterial(id: string) {
    setTrackMaterialIds((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id]
    );
  }

  function moveTrackMaterial(fromIndex: number, toIndex: number) {
    if (fromIndex === toIndex) {
      return;
    }

    setTrackMaterialIds((current) => {
      const next = [...current];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next;
    });
  }

  return (
    <div className="fixed inset-0 z-50 bg-white">
      <div className="flex h-full flex-col">
        <header className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-xl font-semibold text-slate-950">
              Управление PSN HUB
            </h2>
          </div>
          <div className="flex items-center gap-2">
            {user ? (
              <button
                type="button"
                onClick={() => navigate(() => void handleLogout())}
                aria-label="Выйти из аккаунта"
                title="Выйти"
                className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
              >
                <LogOut size={18} />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => navigate(onClose)}
              aria-label="Закрыть"
              className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            >
              <X size={22} />
            </button>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto bg-slate-50 px-5 py-6">
          {!user ? (
            <LoginPanel
              email={loginEmail}
              password={loginPassword}
              message={message}
              isSubmitting={isSubmitting}
              onEmailChange={setLoginEmail}
              onPasswordChange={setLoginPassword}
              onSubmit={handleEmailLogin}
              onGoogle={handleGoogleLogin}
            />
          ) : !isAdmin ? (
            <div className="mx-auto max-w-xl rounded-xl bg-white p-6 shadow-sm ring-1 ring-slate-200">
              <p className="text-sm text-slate-600">
                Аккаунт {user.email} не совпадает с ADMIN_EMAIL.
              </p>
            </div>
          ) : (
            <div className="mx-auto max-w-7xl space-y-6">
              <div className="flex flex-wrap gap-2">
                <PillButton
                  active={section === "add"}
                  icon={<PlusCircle size={16} />}
                  label="Добавление"
                  onClick={() => navigate(() => {
                    setSection("add");
                    setSelectedEntityId(null);
                  })}
                />
                <PillButton
                  active={section === "archive"}
                  icon={<Archive size={16} />}
                  label="Архив и управление"
                  onClick={() => navigate(() => {
                    setSection("archive");
                    setSelectedEntityId(null);
                  })}
                />
                <PillButton
                  active={section === "users"}
                  icon={<Users size={16} />}
                  label="Пользователи"
                  onClick={() => navigate(() => {
                    setSection("users");
                    setSelectedEntityId(null);
                  })}
                />
                <PillButton
                  active={section === "groups"}
                  icon={<Users size={16} />}
                  label="Группы"
                  onClick={() => navigate(() => {
                    setSection("groups");
                    setSelectedEntityId(null);
                  })}
                />
                <PillButton
                  active={section === "programs"}
                  icon={<FolderOpen size={16} />}
                  label="Программы"
                  onClick={() => navigate(() => setSection("programs"))}
                />
                <PillButton
                  active={section === "activity"}
                  icon={<BarChart3 size={16} />}
                  label="Статистика"
                  onClick={() => navigate(() => setSection("activity"))}
                />
              </div>

              {section === "add" ? (
                addMode === "menu" ? (
                  <div className="grid gap-5 md:grid-cols-3">
                    <AddChoice
                      icon={<FolderOpen size={28} />}
                      title="Добавить обучающий трек"
                      description="Собрать материалы в нужном порядке."
                      onClick={() => chooseAddMode("track")}
                    />
                    <AddChoice
                      icon={<GraduationCap size={28} />}
                      title="Добавить видеоматериал"
                      description="Видео, спикер, темы и описание."
                      onClick={() => chooseAddMode("webinar")}
                    />
                    <AddChoice
                      icon={<BookOpen size={28} />}
                      title="Пополнить базу знаний"
                      description="PDF, документ, таблица или презентация."
                      onClick={() => chooseAddMode("knowledge")}
                    />
                    <AddChoice
                      icon={<FileSpreadsheet size={28} />}
                      title="Импорт в скрытый трек"
                      description="Добавить пакет готовых материалов."
                      onClick={() => chooseAddMode("private-import")}
                    />
                  </div>
                ) : addMode === "private-import" ? (
                  db && user ? <PrivateTrackImport db={db} user={user} tracks={tracks}
                    onBack={() => setAddMode("menu")} /> : null
                ) : addMode === "track" ? (
                  <TrackCreateForm
                    form={trackForm}
                    groups={trainingGroups}
                    materials={materials}
                    selectedIds={trackMaterialIds}
                    isSubmitting={isSubmitting}
                    onBack={() => navigate(() => setAddMode("menu"))}
                    onReset={() => { setTrackForm(initialTrackForm); setTrackMaterialIds([]); }}
                    onFormChange={setTrackForm}
                    onSubmit={handleTrackSubmit}
                    onToggleMaterial={toggleTrackMaterial}
                    onMoveMaterial={moveTrackMaterial}
                  />
                ) : (
                  <MaterialCreateForm
                    mode={addMode}
                    groups={trainingGroups}
                    form={materialForm}
                    allTopicOptions={allTopicOptions}
                    onAddCategory={addVideoCategory}
                    formatDatalist={formatDatalist}
                    isSubmitting={isSubmitting}
                    onBack={() => navigate(() => setAddMode("menu"))}
                    onFormChange={setMaterialForm}
                    onSubmit={handleMaterialSubmit}
                  />
                )
              ) : section === "archive" ? (
                <ArchiveWorkspace
                  mode={archiveMode}
                  filter={archiveFilter}
                  selectedId={selectedEntityId}
                  materials={materials}
                  tracks={tracks}
                  groups={trainingGroups}
                  allTopicOptions={allTopicOptions}
                  onAddCategory={addVideoCategory}
                  onModeChange={(mode) => navigate(() => {
                    setArchiveMode(mode);
                    setSelectedEntityId(null);
                  })}
                  onFilterChange={(filter) => navigate(() => {
                    setArchiveFilter(filter);
                    setSelectedEntityId(null);
                  })}
                  onSelect={(id) => { if (id !== selectedEntityId) navigate(() => setSelectedEntityId(id)); }}
                  onUpdateMaterial={updateMaterial}
                  onUpdateTrack={updateTrack}
                  onDelete={deleteEntity}
                />
              ) : section === "programs" ? (
                db ? <ProgramsWorkspace db={db} tracks={tracks} groups={trainingGroups} users={accessUsers} materials={materials} /> : null
              ) : section === "activity" ? (
                <ActivityWorkspace tracks={tracks} />
              ) : section === "groups" ? (
                <TrainingGroupsWorkspace
                  groups={trainingGroups}
                  users={accessUsers}
                  materials={materials}
                  tracks={tracks}
                />
              ) : (
                <>
                {CRM_BACKGROUND_IMPORT ? <CrmImportJobStatus state={backgroundImport} /> : null}
                <UsersWorkspace
                  credentialOwnerId={user?.email?.toLowerCase() === ADMIN_EMAIL.toLowerCase() ? user.uid : null}
                  users={accessUsers}
                  onUpdate={updateAccessUser}
                  manualUserForm={manualUserForm}
                  trainingGroups={trainingGroups}
                  importPreview={importPreview}
                  importConflicts={importConflicts}
                  importArchiveMissing={importArchiveMissing}
                  importTemporaryPassword={importTemporaryPassword}
                  lastImport={lastImport}
                  isSubmitting={isSubmitting || backgroundImport.busy}
                  onManualUserChange={setManualUserForm}
                  onManualUserSubmit={handleManualUserSubmit}
                  onImportArchiveMissingChange={setImportArchiveMissing}
                  onImportTemporaryPasswordChange={setImportTemporaryPassword}
                  onImportFile={handleImportFile}
                  onWebImportSubmit={handleWebImportSubmit}
                />
                </>
              )}

              {message ? (
                <p className="rounded-lg bg-white px-4 py-3 text-sm font-medium text-slate-600 shadow-sm ring-1 ring-slate-200">
                  {message}
                </p>
              ) : null}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

function LoginPanel({
  email,
  password,
  message,
  isSubmitting,
  onEmailChange,
  onPasswordChange,
  onSubmit,
  onGoogle
}: {
  email: string;
  password: string;
  message: string;
  isSubmitting: boolean;
  onEmailChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onGoogle: () => void;
}) {
  return (
    <div className="mx-auto max-w-xl rounded-xl bg-white p-6 shadow-sm ring-1 ring-slate-200">
      <form onSubmit={onSubmit} className="space-y-4">
        <TextField
          label="Почта администратора"
          type="email"
          value={email}
          onChange={onEmailChange}
          required
        />
        <TextField
          label="Пароль"
          type="password"
          value={password}
          onChange={onPasswordChange}
          required
        />
        <button
          type="submit"
          disabled={isSubmitting}
          className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#ea6a00] px-4 py-2.5 text-sm font-medium text-white transition hover:bg-[#d85f00] disabled:cursor-not-allowed disabled:opacity-60"
        >
          <LogIn size={17} />
          {isSubmitting ? "Вход..." : "Войти по почте"}
        </button>
      </form>
      <button
        type="button"
        onClick={onGoogle}
        className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
      >
        <LogIn size={17} />
        Войти через Google
      </button>
      {message ? (
        <p className="mt-3 text-sm font-medium text-slate-500">{message}</p>
      ) : null}
    </div>
  );
}

function AddChoice({
  icon,
  title,
  description,
  onClick
}: {
  icon: ReactNode;
  title: string;
  description: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-xl bg-white p-6 text-left shadow-sm ring-1 ring-slate-200 transition hover:ring-[#ea6a00]/40"
    >
      <span className="mb-5 flex h-14 w-14 items-center justify-center rounded-xl bg-orange-50 text-[#ea6a00]">
        {icon}
      </span>
      <span className="block text-lg font-semibold text-slate-950">{title}</span>
      <span className="mt-2 block text-sm leading-6 text-slate-500">
        {description}
      </span>
    </button>
  );
}

function MaterialCreateForm({
  mode,
  form,
  groups,
  allTopicOptions,
  onAddCategory,
  formatDatalist,
  isSubmitting,
  onBack,
  onFormChange,
  onSubmit
}: {
  mode: Extract<AddMode, "webinar" | "knowledge">;
  form: typeof initialMaterialForm;
  groups: TrainingGroup[];
  allTopicOptions: string[];
  onAddCategory: (name: string) => Promise<string | null>;
  formatDatalist: string[];
  isSubmitting: boolean;
  onBack: () => void;
  onFormChange: (form: typeof initialMaterialForm) => void;
  onSubmit: () => Promise<boolean>;
}) {
  const isWebinar = mode === "webinar";
  const formRef = useRef<HTMLFormElement>(null);
  const [uploading, setUploading] = useState(false);
  const [coverUploading, setCoverUploading] = useState(false);
  const latestForm = useRef(form);
  latestForm.current = form;
  const [sourceChoice, setSourceChoice] = useState<VideoSource | null>(null);
  const [sourceError, setSourceError] = useState("");
  const videoSource = sourceChoice ?? videoSourceOf(form.url);
  const emptyForm = { ...initialMaterialForm, type: (isWebinar ? "video" : "file") as MaterialType, format: isWebinar ? "Вебинар" : "PDF" };
  const save = useEditorDraft(form, async () => {
    if (uploading || coverUploading) return false;
    if (isWebinar && !validVideoSource(videoSource, form.url)) {
      setSourceError(videoSource === "file" ? "Сначала загрузите MP4." : "Введите ссылку на видео.");
      return false;
    }
    if (!formRef.current?.reportValidity()) return false;
    const saved = await onSubmit();
    if (saved) { setSourceChoice(null); setSourceError(""); }
    return saved;
  }, () => { setSourceChoice(null); setSourceError(""); onFormChange(emptyForm); }, emptyForm);

  return (
    <form
      ref={formRef}
      inert={isSubmitting}
      onSubmit={(event) => { event.preventDefault(); void save(); }}
      className="rounded-xl bg-white p-5 shadow-sm ring-1 ring-slate-200"
    >
      <FormHeader
        title={isWebinar ? "Добавить видеоматериал" : "Пополнить базу знаний"}
        onBack={onBack}
      />
      <div className="mt-5 grid gap-4 md:grid-cols-2">
        {isWebinar ? <h3 className="text-sm font-semibold text-slate-900 md:col-span-2">Основное</h3> : null}
        <TextField
          label="Название"
          value={form.title}
          onChange={(value) => onFormChange({ ...form, title: value })}
          required
        />
        {isWebinar ? (
          <label className="text-sm font-medium text-slate-700">Формат
            <select required value={form.format} onChange={(event) => onFormChange({ ...form, format: event.target.value })}
              className="mt-2 w-full rounded-lg border border-slate-200 px-3 py-2.5 text-slate-900">
              {videoFormats.map((format) => <option key={format} value={format}>{format}</option>)}
            </select>
          </label>
        ) : <TextField label="Формат базы знаний" value={form.format} list="knowledge-formats"
          placeholder="PDF, Документ, Таблица..." onChange={(value) => onFormChange({ ...form, format: value })} required />}
        {isWebinar ? <VideoSourceField source={videoSource} value={form.url} uploading={uploading} error={sourceError}
          onBusy={setUploading}
          onSourceChange={(source) => {
            setSourceChoice(source);
            setSourceError("");
            onFormChange({ ...latestForm.current, url: "" });
          }}
          onChange={(url) => { setSourceError(""); onFormChange({ ...latestForm.current, url }); }} />
          : <TextField label="Ссылка на файл" value={form.url} placeholder="https://..."
            onChange={(value) => onFormChange({ ...form, url: value })} required />}
        <label className="text-sm font-medium text-slate-700 md:col-span-2">
          Описание
          <textarea value={form.description} onChange={(event) => onFormChange({ ...form, description: event.target.value })}
            required rows={4}
            className="mt-2 w-full resize-none rounded-lg border border-slate-200 px-3 py-2.5 text-slate-900 outline-none transition focus:border-[#ea6a00] focus:ring-2 focus:ring-orange-100" />
        </label>
        {!isWebinar ? <label className="text-sm font-medium text-slate-700">
          Тип материала
          <select
            value={form.type}
            onChange={(event) =>
              onFormChange({ ...form, type: event.target.value as MaterialType })
            }
            className="mt-2 w-full rounded-lg border border-slate-200 px-3 py-2.5 text-slate-900 outline-none transition focus:border-[#ea6a00] focus:ring-2 focus:ring-orange-100"
          >
            <option value="video">Видео</option>
            <option value="file">Файл</option>
          </select>
        </label> : null}
        {isWebinar ? <h3 className="text-sm font-semibold text-slate-900 md:col-span-2">Классификация</h3> : null}
        <datalist id="knowledge-formats">
          {formatDatalist.map((format) => (
            <option key={format} value={format} />
          ))}
        </datalist>
        {isWebinar ? <CategoryPicker value={form.category} options={allTopicOptions}
          onChange={(category) => onFormChange({ ...form, category })} onAdd={onAddCategory} /> : <TextField
          label="Темы / категории"
          value={form.category}
          placeholder="Маркетинг, Продажи"
          list="admin-all-topics"
          onChange={(value) => onFormChange({ ...form, category: value })}
          required
        />}
        <datalist id="admin-all-topics">
          {allTopicOptions.map((topic) => (
            <option key={topic} value={topic} />
          ))}
        </datalist>
        <TextField
          label="Теги"
          value={form.tags}
          placeholder="новичкам, чек-лист, b2b"
          list="admin-all-tags"
          onChange={(value) => onFormChange({ ...form, tags: value })}
        />
        {isWebinar ? <h3 className="text-sm font-semibold text-slate-900 md:col-span-2">Дополнительное</h3> : null}
        <TextField
          label="Длительность, минут"
          type="number"
          value={String(form.duration)}
          onChange={(value) => onFormChange({ ...form, duration: Number(value) })}
          required
        />
        <TextField
          label="Ссылка на тестирование"
          value={form.testUrl}
          placeholder="https://testograf-app.pages.dev/#t=..."
          onChange={(value) => onFormChange({ ...form, testUrl: value })}
        />
        {isWebinar ? (
          <>
            <TextField
              label="Автор / Спикер"
              value={form.speakerName}
              onChange={(value) => onFormChange({ ...form, speakerName: value })}
            />
            <TextField
              label="Компания / Организатор"
              value={form.speakerCompany}
              onChange={(value) =>
                onFormChange({ ...form, speakerCompany: value })
              }
            />
            <label className="text-sm font-medium text-slate-700">
              Метка на обложке
              <select
                value={form.trendingStamp}
                onChange={(event) =>
                  onFormChange({
                    ...form,
                    trendingStamp: event.target.value as TrendingStamp | ""
                  })
                }
                className="mt-2 w-full rounded-lg border border-slate-200 px-3 py-2.5 text-slate-900 outline-none transition focus:border-[#ea6a00] focus:ring-2 focus:ring-orange-100"
              >
                <option value="">Без штампа</option>
                {trendingStampOptions.map((stamp) => (
                  <option key={stamp} value={stamp}>
                    {stamp}
                  </option>
                ))}
              </select>
            </label>
          </>
        ) : null}
        <CoverField label={mode === "webinar" ? "Обложка видео" : "Обложка"} value={form.coverUrl} onBusy={setCoverUploading}
          onChange={(coverUrl) => onFormChange({ ...latestForm.current, coverUrl })} />
        {isWebinar ? <h3 className="text-sm font-semibold text-slate-900 md:col-span-2">Публикация</h3> : null}
        <label className="flex items-center gap-2 text-sm text-slate-700 md:col-span-2">
          <input type="checkbox" checked={form.hiddenFromLibrary} onChange={(event) => onFormChange({ ...form, hiddenFromLibrary: event.target.checked })} />
          {isWebinar ? "Скрывать из Видеотеки" : "Скрывать из библиотеки"}
        </label>
        <AudiencePicker audience={form.audience} groups={groups} onChange={(audience) => onFormChange({ ...form, audience })} />
      </div>
      <SubmitButton isSubmitting={isSubmitting || uploading || coverUploading} label="Добавить материал" />
    </form>
  );
}

function TrackCreateForm({
  form,
  groups,
  materials,
  selectedIds,
  isSubmitting,
  onBack,
  onFormChange,
  onSubmit,
  onReset,
  onToggleMaterial,
  onMoveMaterial
}: {
  form: typeof initialTrackForm;
  groups: TrainingGroup[];
  materials: Material[];
  selectedIds: string[];
  isSubmitting: boolean;
  onBack: () => void;
  onFormChange: (form: typeof initialTrackForm) => void;
  onSubmit: () => Promise<boolean>;
  onReset: () => void;
  onToggleMaterial: (id: string) => void;
  onMoveMaterial: (from: number, to: number) => void;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const latestForm = useRef(form);
  latestForm.current = form;
  const [coverUploading, setCoverUploading] = useState(false);
  const save = useEditorDraft({ form, selectedIds }, async () => {
    if (coverUploading) return false;
    if (!formRef.current?.reportValidity()) return false;
    return onSubmit();
  }, onReset, { form: initialTrackForm, selectedIds: [] });

  return (
    <form
      ref={formRef}
      inert={isSubmitting}
      onSubmit={(event) => { event.preventDefault(); void save(); }}
      className="rounded-xl bg-white p-5 shadow-sm ring-1 ring-slate-200"
    >
      <FormHeader title="Добавить обучающий трек" onBack={onBack} />
      <div className="mt-5 grid gap-5 xl:grid-cols-[1fr_1fr]">
        <div className="space-y-4">
          <TextField
            label="Название трека"
            value={form.title}
            onChange={(value) => onFormChange({ ...form, title: value })}
            required
          />
          <CoverField label="Обложка трека" value={form.coverUrl} onBusy={setCoverUploading}
            onChange={(coverUrl) => onFormChange({ ...latestForm.current, coverUrl })} />
          <TextField
            label="Ссылка на тестирование"
            value={form.testUrl}
            placeholder="https://testograf-app.pages.dev/#t=..."
            onChange={(value) => onFormChange({ ...form, testUrl: value })}
          />
          <TextField
            label="Теги трека"
            value={form.tags}
            placeholder="старт, продажи, новички"
            onChange={(value) => onFormChange({ ...form, tags: value })}
          />
          <label className="text-sm font-medium text-slate-700">
            Описание трека
            <textarea
              value={form.description}
              onChange={(event) =>
                onFormChange({ ...form, description: event.target.value })
              }
              required
              rows={4}
              className="mt-2 w-full resize-none rounded-lg border border-slate-200 px-3 py-2.5 text-slate-900 outline-none transition focus:border-[#ea6a00] focus:ring-2 focus:ring-orange-100"
            />
          </label>
          <AudiencePicker audience={form.audience} groups={groups} onChange={(audience) => onFormChange({ ...form, audience })} />
        </div>

        <TrackMaterialPicker materials={materials} selectedIds={selectedIds} onToggle={onToggleMaterial} onMove={onMoveMaterial} />
      </div>
      <TrackInfoEditor blocks={form.infoBlocks} materialIds={selectedIds} materials={materials} onChange={(infoBlocks) => onFormChange({ ...form, infoBlocks })} />
      <div className="mt-4">
        <TrackPreview track={{ ...form, id: "preview", materialIds: selectedIds, tags: splitList(form.tags), createdAt: new Date() }} materials={materials} />
      </div>
      <SubmitButton isSubmitting={isSubmitting || coverUploading} label="Добавить трек" />
    </form>
  );
}

function ManualUserCreateForm({
  form,
  groups,
  isSubmitting,
  onFormChange,
  onSubmit
}: {
  form: typeof initialManualUserForm;
  groups: TrainingGroup[];
  isSubmitting: boolean;
  onFormChange: (form: typeof initialManualUserForm) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const [groupSearch, setGroupSearch] = useState("");
  const activeGroups = groups.filter((group) => !group.archived);
  const matchingGroups = activeGroups.filter((group) => matchesAdminSearch(groupSearch, group.name, group.officeId));
  return (
    <form
      onSubmit={onSubmit}
      className="rounded-xl bg-white p-5 shadow-sm ring-1 ring-slate-200"
    >
      <div className="flex flex-col gap-2">
        <h3 className="text-lg font-semibold text-slate-950">
          Добавить пользователя вручную
        </h3>
        <p className="max-w-3xl text-sm leading-6 text-slate-500">
          Для ученика выберите роль «Внешний».
        </p>
      </div>

      <div className="mt-5 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <TextField
          label={form.trainingRole === "EXTERNAL" ? "CRM ID студента (если есть)" : "CRM ID пользователя"}
          value={form.crmId}
          placeholder="Из карточки сотрудника, не ID офиса"
          onChange={(value) => onFormChange({ ...form, crmId: value })}
          required={form.trainingRole !== "EXTERNAL"}
        />
        <TextField
          label="Логин или ФИО для входа"
          value={form.login}
          placeholder="Например: Миронова Марина"
          onChange={(value) => onFormChange({ ...form, login: value })}
          required
        />
        <TextField
          label="Имя в списке"
          value={form.displayName}
          placeholder="Как показывать в админке"
          onChange={(value) => onFormChange({ ...form, displayName: value })}
          required={form.trainingRole === "EXTERNAL"}
        />
        {form.trainingRole !== "EXTERNAL" && <TextField
          label="Название офиса"
          value={form.office}
          onChange={(value) => onFormChange({ ...form, office: value })}
        />}
        <label className="text-sm font-medium text-slate-700">Учебная роль
          <select value={form.trainingRole} onChange={(event) => onFormChange({ ...form, trainingRole: event.target.value as typeof form.trainingRole })}
            className="mt-2 w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm" required>
            <option value="">Выберите роль</option>
            <option value="HEAD">Руководитель</option>
            <option value="MANAGER">Менеджер</option>
            <option value="EMPLOYEE">Сотрудник</option>
            <option value="PARTNER">Партнёр</option>
            <option value="EXTERNAL">Внешний</option>
          </select>
        </label>
        <fieldset className="min-w-0 text-sm font-medium text-slate-700">
          <legend>Группы</legend>
          <div className="mt-2"><AdminListSearch label="Поиск по группам" value={groupSearch} onChange={setGroupSearch} /></div>
          <div className="mt-2 max-h-40 overflow-y-auto rounded-lg border border-slate-200 p-2">
            {matchingGroups.map((group) => <label key={group.id} className="flex items-start gap-2 rounded-md px-2 py-1.5 font-normal hover:bg-slate-50">
              <input type="checkbox" checked={form.groupIds.includes(group.id)} className="mt-0.5 accent-[#ea6a00]"
                onChange={(event) => onFormChange({ ...form, groupIds: event.target.checked
                  ? [...form.groupIds, group.id] : form.groupIds.filter((id) => id !== group.id) })} />
              <span className="min-w-0 break-words">{group.name} <span className="text-xs text-slate-500">{group.kind === "office" ? "· офис CRM" : ""}</span></span>
            </label>)}
            {!matchingGroups.length ? <p className="px-2 py-1.5 text-xs font-normal text-slate-500">{activeGroups.length ? "Группы не найдены." : "Группы пока не созданы."}</p> : null}
          </div>
        </fieldset>
        <TextField
          label="Почта"
          type="email"
          value={form.email}
          onChange={(value) => onFormChange({ ...form, email: value })}
          required={form.trainingRole === "EXTERNAL"}
        />
        {form.trainingRole === "EXTERNAL" ? <TextField label="Доступ до (включительно, Казахстан)"
          type="date" value={form.accessUntil} required={!form.crmId.trim()}
          onChange={(value) => onFormChange({ ...form, accessUntil: value })} /> : <TextField
          label="Телефон"
          value={form.phone}
          onChange={(value) => onFormChange({ ...form, phone: value })}
        />}
        <TextField
          label="Первоначальный пароль"
          type="password"
          value={form.accessCode}
          placeholder="Пользователь сменит его при первом входе"
          onChange={(value) => onFormChange({ ...form, accessCode: value })}
          required
        />
      </div>

      <div className="mt-5 flex justify-end">
        <button
          type="submit"
          disabled={isSubmitting}
          className="inline-flex items-center gap-2 rounded-lg bg-[#ea6a00] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#cf5e00] disabled:cursor-wait disabled:opacity-60"
        >
          <UserCheck size={17} />
          {isSubmitting ? "Создаем..." : "Дать доступ"}
        </button>
      </div>
    </form>
  );
}

function CrmImportPanel({
  preview,
  conflicts,
  archiveMissing,
  temporaryPassword,
  lastImport,
  isSubmitting,
  onArchiveMissingChange,
  onTemporaryPasswordChange,
  onFile,
  onSubmit
}: {
  preview: ImportPreview | null;
  conflicts: ImportConflict[];
  archiveMissing: boolean;
  temporaryPassword: string;
  lastImport: ImportHistoryItem | null;
  isSubmitting: boolean;
  onArchiveMissingChange: (value: boolean) => void;
  onTemporaryPasswordChange: (value: string) => void;
  onFile: (file: File | null) => Promise<void>;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <form
      onSubmit={onSubmit}
      className="rounded-xl bg-white p-5 shadow-sm ring-1 ring-slate-200"
    >
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <div className="flex items-center gap-2 text-[#ea6a00]">
            <FileSpreadsheet size={20} />
            <h3 className="text-lg font-semibold text-slate-950">
              Импорт пользователей из CRM
            </h3>
          </div>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-500">
            Загрузите полную Excel-выгрузку. Система обновит сотрудников, создаст
            новых и архивирует заблокированных. Личные пароли и прогресс действующих
            пользователей сохранятся.
          </p>
        </div>

        <label className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50">
          <FileSpreadsheet size={17} />
          Выбрать .xlsx
          <input
            type="file"
            accept=".xlsx,.xls"
            className="sr-only"
            onChange={(event) => void onFile(event.target.files?.[0] ?? null)}
          />
        </label>
      </div>

      {lastImport ? (
        <div className="mt-5 rounded-lg border border-emerald-100 bg-emerald-50 p-4 text-sm text-emerald-900">
          <p className="font-semibold">Последний импорт завершен</p>
          <p className="mt-1 leading-6">
            {formatDate(lastImport.createdAt)} · {lastImport.actor || "администратор"} ·
            импортировано: {lastImport.imported}, создано: {lastImport.created},
            обновлено: {lastImport.updated}, пропущено: {lastImport.skipped}
            {lastImport.rotatedPasswords ? ` · временных паролей заменено: ${lastImport.rotatedPasswords}` : ""}
            {lastImport.archiveMissing ? " · архивация отсутствующих включалась" : ""}
          </p>
          {lastImport.fileName ? (
            <p className="mt-1 break-all text-xs text-emerald-700">
              Файл: {lastImport.fileName}
            </p>
          ) : null}
        </div>
      ) : null}

      {conflicts.length ? (
        <details open className="mt-5 rounded-lg border border-amber-200 bg-amber-50 p-4">
          <summary className="cursor-pointer text-sm font-semibold text-slate-900">
            Требуют ручной проверки: {conflicts.length}
          </summary>
          <p className="mt-2 text-xs text-slate-600">
            Эти записи не изменены. Сверьте CRM ID и логин с существующими аккаунтами перед повторным импортом.
          </p>
          <div className="mt-3 max-h-64 overflow-auto text-sm">
            {conflicts.map((item, index) => (
              <p key={`${item.crmId}:${index}`} className="border-t border-amber-200 py-2">
                <span className="font-mono">{item.crmId || "Без CRM ID"}</span> · {item.displayName || "Без ФИО"} · {item.login} · {item.reason}
              </p>
            ))}
          </div>
        </details>
      ) : null}

      {preview ? (
        <div className="mt-5 space-y-5">
          <div className="rounded-lg bg-slate-50 p-4 ring-1 ring-slate-200">
            <p className="break-all text-sm font-semibold text-slate-900">
              {preview.fileName}
            </p>
            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <ImportStat label="Всего строк" value={preview.totalRows} />
              <ImportStat label="К обработке" value={preview.validUsers.length} />
              <ImportStat label="Без ID или логина" value={preview.skippedMissing} />
              <ImportStat label="Без доступа CRM / заблокированы" value={preview.skippedBlocked + preview.blockedCrmIdsWithoutLogin.length} />
              <ImportStat
                label="Строки других офисов"
                value={preview.duplicateIds}
              />
            </div>
            <p className="mt-3 text-xs text-slate-600">
              Офисных привязок: {preview.officeLinks}. Автологин по имени и фамилии: {preview.nameFallbackCount}. Конфликтных записей: {preview.conflictingIds}.
              {preview.isActiveUsersReport ? " Отсутствующих в этой выборке пользователей не архивируем." : ""}
            </p>
          </div>

          {preview.usersForManualBinding.length ? (
            <details className="rounded-lg border border-amber-200 bg-amber-50 p-4">
              <summary className="cursor-pointer text-sm font-semibold text-slate-900">
                Без логина: {preview.usersForManualBinding.length} пользователей для ручной привязки
              </summary>
              <p className="mt-2 text-xs text-slate-600">
                Аккаунты для них не создаются. Сверьте CRM ID и назначьте логины вручную до следующего импорта.
              </p>
              <div className="mt-3 max-h-64 overflow-auto text-sm">
                {preview.usersForManualBinding.map((item) => (
                  <p key={item.crmId} className="border-t border-amber-200 py-2">
                    <span className="font-mono">{item.crmId}</span> · {item.displayName || "Без ФИО"} · {item.crmUserTypes.join("; ") || "Тип не указан"}
                    {item.isBlocked ? " · доступ в CRM отключён" : ""}
                    {item.conflictingAccess ? " · конфликт доступа между строками" : ""}
                  </p>
                ))}
              </div>
            </details>
          ) : null}

          <label className="block max-w-md text-sm font-medium text-slate-800">
            Общий временный пароль для новых пользователей и CRM-аккаунтов без личного пароля
            <input
              type="password"
              value={temporaryPassword}
              onChange={(event) => onTemporaryPasswordChange(event.target.value)}
              autoComplete="new-password"
              minLength={6}
              maxLength={128}
              required
              placeholder="Минимум 6 символов, буква и цифра"
              className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-slate-950 outline-none focus:border-[#ea6a00]"
            />
            <span className="mt-1 block text-xs font-normal text-slate-500">
              Пароль не сохраняется в истории импорта. Личные пароли, пароли после точечного
              сброса администратором и пароли вручную созданных аккаунтов не изменятся.
            </span>
          </label>

          {!preview.isActiveUsersReport ? <label className="flex items-start gap-3 rounded-lg border border-slate-200 p-3 text-sm text-slate-600">
            <input
              type="checkbox"
              checked={archiveMissing}
              onChange={(event) => onArchiveMissingChange(event.target.checked)}
              className="mt-1 h-4 w-4 rounded border-slate-300 text-[#ea6a00] focus:ring-[#ea6a00] disabled:cursor-not-allowed disabled:opacity-50"
            />
            <span>
              Архивировать пользователей, которых нет в этой выгрузке. Их прогресс
              не удаляется. Оставляйте включенным только для полной CRM-выгрузки,
              а не частичной выборки.
            </span>
          </label> : null}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={isSubmitting || preview.validUsers.length === 0 || !temporaryPassword}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#ea6a00] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#cf5e00] disabled:cursor-wait disabled:opacity-60"
            >
              <UserCheck size={17} />
              {isSubmitting ? "Импортируем..." : "Импортировать"}
            </button>
          </div>
        </div>
      ) : null}
    </form>
  );
}

function ImportStat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg bg-white px-3 py-3 ring-1 ring-slate-200">
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <p className="mt-1 text-xl font-semibold text-slate-950">{value}</p>
    </div>
  );
}

type D1ReconciliationItem = {
  collection: string;
  firestore: number;
  d1: number;
  difference: number;
  matches: boolean;
};

function D1ReconciliationPanel() {
  const [checking, setChecking] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncProgress, setSyncProgress] = useState("");
  const [checkedAt, setCheckedAt] = useState("");
  const [items, setItems] = useState<D1ReconciliationItem[]>([]);
  const [error, setError] = useState("");
  const apiBase = (
    process.env.NEXT_PUBLIC_CONTENT_API_URL?.trim()
      || "https://api.psnhub.kz/v1/catalog"
  ).replace(/\/v1\/catalog\/?$/, "");

  const check = async () => {
    if (!auth?.currentUser || !apiBase) {
      setError("Проверка D1 доступна только на тестовом стенде с подключённым API.");
      return;
    }
    setChecking(true);
    setError("");
    try {
      const token = await getIdToken(auth.currentUser);
      const response = await fetch(`${apiBase}/admin/reconciliation`, {
        headers: { authorization: `Bearer ${token}` }
      });
      const body = await response.json() as {
        checkedAt?: string;
        collections?: D1ReconciliationItem[];
        message?: string;
      };
      if (!response.ok || !body.collections) throw new Error(body.message || "Сверка не выполнена.");
      setItems(body.collections);
      setCheckedAt(body.checkedAt ?? new Date().toISOString());
      return body.collections;
    } catch (checkError) {
      setError(checkError instanceof Error ? checkError.message : "Сверка не выполнена.");
    } finally {
      setChecking(false);
    }
  };

  const mismatches = items.filter((item) => !item.matches);

  const syncMismatches = async () => {
    if (!auth?.currentUser || !apiBase || !mismatches.length) return;
    setSyncing(true);
    setError("");
    try {
      const token = await getIdToken(auth.currentUser);
      for (let collectionIndex = 0; collectionIndex < mismatches.length; collectionIndex += 1) {
        const collection = mismatches[collectionIndex].collection;
        let pageToken = "";
        let runId = "";
        let page = 0;
        do {
          page += 1;
          setSyncProgress(`${collectionIndex + 1} из ${mismatches.length}: ${collection}, страница ${page}`);
          let response: Response | null = null;
          for (let attempt = 1; attempt <= 3; attempt += 1) {
            response = await fetch(`${apiBase}/admin/migrate-page`, {
              method: "POST",
              headers: {
                authorization: `Bearer ${token}`,
                "content-type": "application/json"
              },
              body: JSON.stringify({ collection, pageSize: 100, pageToken, runId })
            });
            if (response.ok || response.status < 500) break;
            await new Promise((resolve) => window.setTimeout(resolve, attempt * 1000));
          }
          const body = await response?.json() as {
            runId?: string;
            nextPageToken?: string | null;
            message?: string;
          } | undefined;
          if (!response?.ok || !body?.runId) throw new Error(body?.message || `Не удалось синхронизировать ${collection}.`);
          runId = body.runId;
          pageToken = body.nextPageToken ?? "";
        } while (pageToken);
      }
      setSyncProgress("Синхронизация завершена. Проверяем результат...");
      await check();
    } catch (syncError) {
      setError(syncError instanceof Error ? syncError.message : "Синхронизация не выполнена.");
    } finally {
      setSyncing(false);
      setSyncProgress("");
    }
  };

  return (
    <section className="border-b border-slate-200 pb-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-slate-950">Сверка Firestore и D1</h3>
          <p className="mt-1 text-sm text-slate-500">Проверяет только количество документов и ничего не изменяет.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={check} disabled={checking || syncing || !apiBase}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 hover:border-[#ea6a00] disabled:cursor-not-allowed disabled:opacity-50">
            <RefreshCw className={`h-4 w-4 ${checking ? "animate-spin" : ""}`} />
            {checking ? "Проверяем..." : "Проверить"}
          </button>
          {mismatches.length ? (
            <button type="button" onClick={syncMismatches} disabled={checking || syncing}
              className="inline-flex items-center gap-2 rounded-lg bg-[#ea6a00] px-3 py-2 text-sm font-semibold text-white hover:bg-[#d45f00] disabled:cursor-not-allowed disabled:opacity-50">
              <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
              {syncing ? "Синхронизируем..." : `Синхронизировать (${mismatches.length})`}
            </button>
          ) : null}
        </div>
      </div>
      {error ? <p className="mt-3 text-sm font-medium text-red-700">{error}</p> : null}
      {syncProgress ? <p className="mt-3 text-sm font-medium text-slate-700">{syncProgress}</p> : null}
      {items.length ? (
        <div className="mt-4 overflow-x-auto">
          <p className={`mb-3 text-sm font-medium ${mismatches.length ? "text-amber-700" : "text-emerald-700"}`}>
            {mismatches.length
              ? `Найдены расхождения в ${mismatches.length} коллекциях.`
              : "Количество документов совпадает во всех коллекциях."}
            {checkedAt ? ` Проверено: ${new Date(checkedAt).toLocaleString("ru-RU")}.` : ""}
          </p>
          <table className="min-w-full text-left text-sm">
            <thead className="text-xs uppercase text-slate-500">
              <tr><th className="py-2 pr-4">Коллекция</th><th className="py-2 pr-4">Firestore</th><th className="py-2 pr-4">D1</th><th className="py-2">Разница</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {items.map((item) => (
                <tr key={item.collection} className={item.matches ? "" : "bg-amber-50"}>
                  <td className="py-2 pr-4 font-mono text-xs text-slate-800">{item.collection}</td>
                  <td className="py-2 pr-4 text-slate-700">{item.firestore}</td>
                  <td className="py-2 pr-4 text-slate-700">{item.d1}</td>
                  <td className={`py-2 font-medium ${item.matches ? "text-emerald-700" : "text-amber-700"}`}>
                    {item.difference > 0 ? `+${item.difference}` : item.difference}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

function UsersWorkspace({
  users,
  credentialOwnerId,
  onUpdate,
  manualUserForm,
  trainingGroups,
  importPreview,
  importConflicts,
  importArchiveMissing,
  importTemporaryPassword,
  lastImport,
  isSubmitting,
  onManualUserChange,
  onManualUserSubmit,
  onImportArchiveMissingChange,
  onImportTemporaryPasswordChange,
  onImportFile,
  onWebImportSubmit
}: {
  users: AccessUser[];
  credentialOwnerId: string | null;
  onUpdate: (id: string, payload: Partial<AccessUser>) => Promise<void>;
  manualUserForm: typeof initialManualUserForm;
  trainingGroups: TrainingGroup[];
  importPreview: ImportPreview | null;
  importConflicts: ImportConflict[];
  importArchiveMissing: boolean;
  importTemporaryPassword: string;
  lastImport: ImportHistoryItem | null;
  isSubmitting: boolean;
  onManualUserChange: (form: typeof initialManualUserForm) => void;
  onManualUserSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onImportArchiveMissingChange: (value: boolean) => void;
  onImportTemporaryPasswordChange: (value: string) => void;
  onImportFile: (file: File | null) => Promise<void>;
  onWebImportSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"active" | "expired" | "archived" | "all">("active");
  const [roleFilter, setRoleFilter] = useState<"all" | "missing" | TrainingRole>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const normalizedSearch = useDeferredValue(search.trim().toLowerCase());
  const [page, setPage] = useState(1);
  const indexedUsers = useMemo(() => users.map((accessUser) => ({ accessUser, searchable: [
    accessUser.displayName, accessUser.login, accessUser.normalizedLogin, accessUser.crmId,
    accessUser.email, accessUser.phone, accessUser.id
  ].join(" ").toLowerCase() })), [users]);
  const filteredUsers = useMemo(() => indexedUsers.filter(({ accessUser, searchable }) => {
    const expired = !hasCurrentAccess(accessUser);
    if (status === "expired" && (!expired || accessUser.archived)) return false;
    if (status === "active" && (!accessUser.active || accessUser.archived || expired)) {
      return false;
    }

    if (status === "archived" && !accessUser.archived) {
      return false;
    }

    if (roleFilter === "missing" && accessUser.trainingRole) return false;
    if (roleFilter !== "all" && roleFilter !== "missing" && accessUser.trainingRole !== roleFilter) return false;

    return searchable.includes(normalizedSearch);
  }).map(({ accessUser }) => accessUser), [indexedUsers, normalizedSearch, status, roleFilter]);
  const pageSize = 40;
  const pageCount = Math.max(1, Math.ceil(filteredUsers.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const pageUsers = filteredUsers.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const selectedUser = users.find((accessUser) => accessUser.id === selectedId);

  return (
    <div className="space-y-5">
      <D1ReconciliationPanel />
      <CrmImportPanel
        preview={importPreview}
        conflicts={importConflicts}
        archiveMissing={importArchiveMissing}
        temporaryPassword={importTemporaryPassword}
        lastImport={lastImport}
        isSubmitting={isSubmitting}
        onArchiveMissingChange={onImportArchiveMissingChange}
        onTemporaryPasswordChange={onImportTemporaryPasswordChange}
        onFile={onImportFile}
        onSubmit={onWebImportSubmit}
      />
      <WeeklyCodeGenerator />
      <ManualUserCreateForm
        form={manualUserForm}
        groups={trainingGroups}
        isSubmitting={isSubmitting}
        onFormChange={onManualUserChange}
        onSubmit={onManualUserSubmit}
      />

      <section className="rounded-xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h3 className="text-lg font-semibold text-slate-950">
              Пользователи
            </h3>
            <p className="mt-1 text-sm leading-6 text-slate-500">
              Всего в реестре: {users.length}. Пароли не отображаются и не
              сохраняются в Firestore.
            </p>
            {users.length === 0 ? (
              <p className="mt-2 text-sm font-medium text-[#b95200]">
                Список появится после первой защищенной синхронизации с CRM.
              </p>
            ) : null}
          </div>
          <div className="flex w-full flex-wrap gap-2 lg:w-auto">
            <div className="relative min-w-0 flex-1 lg:w-72">
              <Search
                size={17}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
              />
              <input
                value={search}
                onChange={(event) => { setSearch(event.target.value); setPage(1); }}
                placeholder="Имя, логин, телефон или ID"
                className="w-full rounded-lg border border-slate-200 py-2.5 pl-10 pr-3 text-sm outline-none transition focus:border-[#ea6a00] focus:ring-2 focus:ring-orange-100"
              />
            </div>
            <select
              value={roleFilter}
              onChange={(event) => { setRoleFilter(event.target.value as typeof roleFilter); setPage(1); }}
              aria-label="Фильтр по учебной роли"
              className="rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700"
            >
              <option value="all">Все роли</option>
              <option value="missing">Без роли</option>
              {Object.entries(TRAINING_ROLE_LABELS).filter(([role]) => role !== "ADMIN").map(([role, label]) => (
                <option key={role} value={role}>{label}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          {([
            ["active", "Активные"],
            ["expired", "Срок истёк"],
            ["archived", "Архив"],
            ["all", "Все"]
          ] as const).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => { setStatus(value); setPage(1); }}
              className={`rounded-lg px-3 py-2 text-xs font-medium transition ${
                status === value
                  ? "bg-[#ea6a00] text-white"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </section>

      <div className="grid gap-5 lg:grid-cols-[23rem_1fr]">
        <aside className="max-h-[65vh] overflow-y-auto rounded-xl bg-white p-3 shadow-sm ring-1 ring-slate-200">
          {pageCount > 1 ? <div className="sticky -top-3 z-10 mb-2 flex items-center justify-between gap-2 bg-white py-2 text-xs text-slate-600">
            <button type="button" aria-label="Предыдущая страница пользователей" title="Предыдущая страница" disabled={currentPage === 1}
              onClick={(event) => { event.currentTarget.closest("aside")?.scrollTo({ top: 0 }); setPage(currentPage - 1); }}
              className="rounded-md border border-slate-200 p-2 disabled:opacity-40"><ChevronLeft size={16} /></button>
            <span>{currentPage} из {pageCount} · {filteredUsers.length} чел.</span>
            <button type="button" aria-label="Следующая страница пользователей" title="Следующая страница пользователей" disabled={currentPage === pageCount}
              onClick={(event) => { event.currentTarget.closest("aside")?.scrollTo({ top: 0 }); setPage(currentPage + 1); }}
              className="rounded-md border border-slate-200 p-2 disabled:opacity-40"><ChevronRight size={16} /></button>
          </div> : null}
          {filteredUsers.length ? (
            <div className="space-y-2">
              {pageUsers.map((accessUser) => (
                <button
                  key={accessUser.id}
                  type="button"
                  onClick={() => setSelectedId(accessUser.id)}
                  className={`w-full rounded-lg border p-3 text-left transition ${
                    selectedId === accessUser.id
                      ? "border-[#ea6a00] bg-orange-50"
                      : "border-slate-200 hover:bg-slate-50"
                  }`}
                >
                  <span className="flex items-start justify-between gap-3">
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-semibold text-slate-900">
                        {accessUser.displayName}
                      </span>
                      <span className="mt-1 block truncate text-xs text-slate-500">
                        {accessUser.login}
                      </span>
                      <span className="mt-1 block truncate text-[11px] text-slate-500">
                        {accessUser.trainingRole ? TRAINING_ROLE_LABELS[accessUser.trainingRole] : "Без учебной роли"}
                        {accessUser.trainingRoleManual ? " · вручную" : ""}
                        {!hasCurrentAccess(accessUser) ? " · срок истёк" : ""}
                      </span>
                      {accessUser.manual ? (
                        <span className="mt-2 inline-flex rounded-full bg-orange-50 px-2 py-0.5 text-[11px] font-medium text-[#b95200]">
                          Ручной доступ
                        </span>
                      ) : null}
                    </span>
                    <span
                      className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${
                        accessUser.active && !accessUser.archived
                          ? "bg-emerald-500"
                          : "bg-slate-300"
                      }`}
                    />
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <p className="p-4 text-sm text-slate-500">Пользователи не найдены.</p>
          )}
        </aside>

        <section className="rounded-xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
          {selectedUser ? (
            <UserEditor
              key={selectedUser.id}
              accessUser={selectedUser}
              canManageCredentials={Boolean(credentialOwnerId && credentialOwnerId !== selectedUser.id)}
              onUpdate={onUpdate}
            />
          ) : (
            <p className="text-sm text-slate-500">
              Выберите пользователя в списке слева.
            </p>
          )}
        </section>
      </div>
    </div>
  );
}

function UserEditor({
  accessUser,
  canManageCredentials,
  onUpdate
}: {
  accessUser: AccessUser;
  canManageCredentials: boolean;
  onUpdate: (id: string, payload: Partial<AccessUser>) => Promise<void>;
}) {
  const [displayName, setDisplayName] = useState(accessUser.displayName);
  const [office, setOffice] = useState(accessUser.office ?? "");
  const [email, setEmail] = useState(accessUser.email ?? "");
  const [phone, setPhone] = useState(accessUser.phone ?? "");
  const external = accessUser.trainingRole === "EXTERNAL";
  const delegatedAdmin = accessUser.hubAdmin === true;
  const canResetPassword = canManageCredentials && accessUser.active && !accessUser.archived &&
    (accessUser.claimState === "claimed" || (delegatedAdmin && !accessUser.claimState));
  const [accessUntil, setAccessUntil] = useState(() => courseAccessDate(accessUser.accessExpiresAtMs));
  const expiryValue = accessUser.crmStudent && !accessUntil ? null : courseAccessEnd(accessUntil);
  const [temporaryPassword, setTemporaryPassword] = useState("");
  const [resetMessage, setResetMessage] = useState("");
  const [resetting, setResetting] = useState(false);
  const [impersonationMessage, setImpersonationMessage] = useState("");
  const [impersonating, setImpersonating] = useState(false);
  const [trainingRole, setTrainingRole] = useState<"auto" | "HEAD" | "MANAGER" | "EMPLOYEE" | "PARTNER">(
    accessUser.trainingRoleManual && ["HEAD", "MANAGER", "EMPLOYEE", "PARTNER"].includes(accessUser.trainingRole ?? "")
      ? accessUser.trainingRole as "HEAD" | "MANAGER" | "EMPLOYEE" | "PARTNER"
      : "auto"
  );
  const [roleSaving, setRoleSaving] = useState(false);
  const [roleMessage, setRoleMessage] = useState("");
  const passwordInputRef = useRef<HTMLInputElement>(null);

  async function saveTrainingRole() {
    if (!auth?.currentUser || roleSaving) return;
    setRoleSaving(true);
    setRoleMessage("");
    try {
      const idToken = await auth.currentUser.getIdToken(true);
      const response = await fetch("/api/admin/set-training-role", {
        method: "POST",
        headers: { authorization: `Bearer ${idToken}`, "content-type": "application/json" },
        body: JSON.stringify({ uid: accessUser.id, role: trainingRole }),
        cache: "no-store"
      });
      const result = (await response.json()) as { message?: string };
      if (!response.ok) throw new Error(result.message ?? "Не удалось сохранить учебную роль.");
      setRoleMessage("Учебная роль сохранена.");
    } catch (error) {
      setRoleMessage(error instanceof Error ? error.message : "Не удалось сохранить учебную роль.");
    } finally {
      setRoleSaving(false);
    }
  }

  async function impersonate() {
    if (!auth?.currentUser || !accessUser.active || accessUser.archived || !hasCurrentAccess(accessUser) ||
        accessUser.passwordResetRequested || accessUser.claimState === "unclaimed" ||
        accessUser.claimState === "claiming" || accessUser.claimState === "manual_review") return;
    if (!window.confirm(`Войти под ${accessUser.displayName}? Все действия будут сохранены от имени сотрудника. Для возврата к админке потребуется войти снова.`)) return;
    setImpersonating(true);
    setImpersonationMessage("");
    try {
      const idToken = await auth.currentUser.getIdToken(true);
      const response = await fetch("/api/admin/impersonate", {
        method: "POST",
        headers: { authorization: `Bearer ${idToken}`, "content-type": "application/json" },
        body: JSON.stringify({ uid: accessUser.id }),
        cache: "no-store"
      });
      const result = (await response.json()) as { token?: string; message?: string };
      if (!response.ok || !result.token) throw new Error(result.message ?? "Не удалось войти под сотрудником.");
      await signInWithCustomToken(auth, result.token);
      window.localStorage.removeItem("travel-edu-session-start");
      window.location.assign("/");
    } catch (error) {
      setImpersonationMessage(error instanceof Error ? error.message : "Не удалось войти под сотрудником.");
      setImpersonating(false);
    }
  }

  async function resetPassword() {
    if (!canResetPassword) return;
    if (!PERSONAL_PASSWORD_PATTERN.test(temporaryPassword) || (delegatedAdmin && temporaryPassword.length < 12)) {
      setResetMessage(delegatedAdmin ? "Введите минимум 12 символов, букву и цифру." : "Введите минимум 6 символов, букву и цифру.");
      return;
    }
    if (!window.confirm(`Сбросить пароль для «${accessUser.displayName}»?`)) return;
    setResetting(true);
    setResetMessage("");
    try {
      const idToken = await auth?.currentUser?.getIdToken();
      const response = await fetch("/api/admin/reset-user-password", {
        method: "POST",
        headers: {
          authorization: `Bearer ${idToken ?? ""}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({ uid: accessUser.id, password: temporaryPassword })
      });
      const result = (await response.json()) as { message?: string };
      if (!response.ok) throw new Error(result.message ?? "Не удалось сбросить пароль.");
      setTemporaryPassword("");
      setResetMessage("Пароль сброшен. Передайте временный пароль сотруднику лично; при входе он создаст новый.");
    } catch (error) {
      setResetMessage(error instanceof Error ? error.message : "Не удалось сбросить пароль.");
    } finally {
      setResetting(false);
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-lg font-semibold text-slate-950">{accessUser.login}</h3>
          <span
            className={`rounded-full px-2.5 py-1 text-xs font-medium ${
              accessUser.active && !accessUser.archived && hasCurrentAccess(accessUser)
                ? "bg-emerald-50 text-emerald-700"
                : "bg-slate-100 text-slate-500"
            }`}
          >
            {accessUser.archived
              ? "В архиве"
              : accessUser.claimState === "unclaimed"
                ? "Ожидает активации"
              : accessUser.claimState === "manual_review"
                ? "Нужна проверка"
              : !hasCurrentAccess(accessUser)
                ? "Срок истёк"
              : accessUser.active
                ? "Активен"
                : "Заблокирован"}
          </span>
        </div>
        <p className="mt-2 break-all font-mono text-xs text-slate-400">
          {external ? (hasCurrentAccess(accessUser) ? "Внешний ученик" : "Внешний ученик · срок истёк") : `CRM ID: ${accessUser.crmId ?? accessUser.id}`}
        </p>
        <p className="mt-1 break-all font-mono text-xs text-slate-400">
          Firebase UID: {accessUser.id}
        </p>
        {canManageCredentials ? <div className="mt-4 flex flex-wrap gap-2">
          {!delegatedAdmin ? <button type="button" onClick={() => void impersonate()}
            disabled={impersonating || !accessUser.active || accessUser.archived || !hasCurrentAccess(accessUser) || accessUser.passwordResetRequested || accessUser.claimState !== "claimed"}
            className="inline-flex items-center gap-2 rounded-lg bg-[#ea6a00] px-3 py-2 text-sm font-semibold text-white hover:bg-[#cf5e00] disabled:cursor-not-allowed disabled:opacity-50">
            <LogIn size={16} />{impersonating ? "Входим..." : "Войти под пользователем"}
          </button> : null}
          <button type="button" onClick={() => passwordInputRef.current?.focus()}
            disabled={!canResetPassword}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            <KeyRound size={16} />Сбросить пароль
          </button>
        </div> : null}
        {impersonationMessage ? <p role="alert" className="mt-2 text-sm text-red-700">{impersonationMessage}</p> : null}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <TextField label="Имя" value={displayName} onChange={setDisplayName} />
        {external ? <TextField label="Доступ до (включительно, Казахстан)" type="date"
          value={accessUntil} onChange={setAccessUntil} /> : <TextField label="Название офиса" value={office} onChange={setOffice} />}
        {!external && <div className="text-sm font-medium text-slate-700">
          <label htmlFor={`training-role-${accessUser.id}`}>Учебная роль</label>
          <div className="mt-2 flex flex-wrap gap-2">
            <select
              id={`training-role-${accessUser.id}`}
              value={trainingRole}
              onChange={(event) => setTrainingRole(event.target.value as typeof trainingRole)}
              className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2.5 font-normal text-slate-900"
            >
              <option value="auto" disabled={!accessUser.crmUserTypes?.length}>По данным CRM</option>
              <option value="HEAD">Руководитель</option>
              <option value="MANAGER">Менеджер</option>
              <option value="EMPLOYEE">Сотрудник</option>
              <option value="PARTNER">Партнёр</option>
            </select>
            <button
              type="button"
              onClick={() => void saveTrainingRole()}
              disabled={roleSaving || (trainingRole === "auto" && !accessUser.crmUserTypes?.length)}
              className="rounded-lg border border-[#ea6a00] px-3 py-2.5 font-semibold text-[#c95b00] hover:bg-orange-50 disabled:opacity-50"
            >
              {roleSaving ? "Сохраняем..." : "Применить"}
            </button>
          </div>
          <p className="mt-1 text-xs font-normal text-slate-500">
            Текущая: {accessUser.trainingRole ? TRAINING_ROLE_LABELS[accessUser.trainingRole] : "Не назначена"}
            {accessUser.trainingRoleManual ? " · назначена вручную" : " · по CRM"}
          </p>
          {roleMessage ? <p role="status" className="mt-1 text-xs font-normal text-slate-700">{roleMessage}</p> : null}
        </div>}
        <TextField label="Контактная почта" value={email} onChange={setEmail} />
        <TextField label="Телефон" value={phone} onChange={setPhone} />
      </div>

      <div className="rounded-lg bg-slate-50 p-4 ring-1 ring-slate-200">
        <div className="flex items-start gap-3">
          <KeyRound size={19} className="mt-0.5 shrink-0 text-slate-400" />
          <div>
            <p className="text-sm font-semibold text-slate-800">Пароль</p>
            <p className="mt-1 text-sm leading-6 text-slate-500">
              Новые пользователи входят с общим временным паролем и обязательно
              заменяют его личным. Пароль действующих сотрудников импорт не меняет.
            </p>
          </div>
        </div>
      </div>

      {canManageCredentials ? <div className="rounded-lg border border-slate-200 p-4">
        <p className="text-sm font-semibold text-slate-800">{delegatedAdmin ? "Сбросить пароль администратора" : "Сбросить пароль сотрудника"}</p>
        <p className="mt-1 text-sm text-slate-500">{delegatedAdmin ? "Задайте отдельный временный пароль из 12 или более символов. При входе администратор заменит его личным." : "Назначьте временный пароль. При следующем входе сотрудник обязательно заменит его личным."}</p>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <input
            ref={passwordInputRef}
            type="password"
            value={temporaryPassword}
            onChange={(event) => setTemporaryPassword(event.target.value)}
            autoComplete="new-password"
            maxLength={128}
            placeholder="Временный пароль"
            aria-label="Временный пароль сотрудника"
            className="min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-[#ea6a00]"
          />
          <button
            type="button"
            onClick={() => void resetPassword()}
            disabled={resetting || !canResetPassword}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-[#ea6a00] px-4 py-2.5 text-sm font-semibold text-[#c95b00] hover:bg-orange-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <KeyRound size={16} />
            {resetting ? "Сбрасываем..." : "Сбросить пароль"}
          </button>
        </div>
        {resetMessage ? <p role="status" className="mt-2 text-sm text-slate-600">{resetMessage}</p> : null}
      </div> : null}

      <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-5">
        <button
          type="button"
          disabled={external && expiryValue !== null && !Number.isFinite(expiryValue)}
          onClick={() =>
            void onUpdate(accessUser.id, {
              ...(external ? { accessExpiresAtMs: expiryValue } : {}),
              displayName,
              office,
              email,
              phone
            })
          }
          className="inline-flex items-center gap-2 rounded-lg bg-[#ea6a00] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#cf5e00]"
        >
          <Save size={17} />
          Сохранить
        </button>
        <button
          type="button"
          onClick={() =>
            void onUpdate(accessUser.id, {
              active: !accessUser.active,
              archived: false
            })
          }
          className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          {accessUser.active ? <UserX size={17} /> : <UserCheck size={17} />}
          {accessUser.active ? "Заблокировать" : "Активировать"}
        </button>
        <button
          type="button"
          onClick={() =>
            void onUpdate(accessUser.id, {
              archived: !accessUser.archived,
              active: accessUser.archived
            })
          }
          className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          {accessUser.archived ? <RotateCcw size={17} /> : <Archive size={17} />}
          {accessUser.archived ? "Вернуть из архива" : "В архив"}
        </button>
      </div>
    </div>
  );
}

function WeeklyCodeGenerator() {
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);

  function generateCode() {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const randomValues = window.crypto.getRandomValues(new Uint8Array(12));
    const groups = [0, 4, 8].map((start) =>
      Array.from(randomValues.slice(start, start + 4))
        .map((value) => alphabet[value % alphabet.length])
        .join("")
    );

    setCode(`EDU-${groups.join("-")}`);
    setCopied(false);
  }

  async function copyCode() {
    if (!code) return;
    await window.navigator.clipboard.writeText(code);
    setCopied(true);
  }

  return (
    <section className="rounded-xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h3 className="text-lg font-semibold text-slate-950">
            Генератор временного пароля
          </h3>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-500">
            Сгенерированный пароль можно использовать для импорта или ручного
            добавления. После первого входа сотрудник заменит его личным.
          </p>
        </div>
        <button
          type="button"
          onClick={generateCode}
          className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw size={17} />
          Сгенерировать
        </button>
      </div>

      {code ? (
        <div className="mt-4 flex flex-col gap-3 rounded-lg bg-slate-50 p-4 ring-1 ring-slate-200 sm:flex-row sm:items-center">
          <code className="min-w-0 flex-1 break-all text-lg font-semibold text-slate-950">
            {code}
          </code>
          <button
            type="button"
            onClick={() => void copyCode()}
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg bg-[#ea6a00] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#cf5e00]"
          >
            <Copy size={17} />
            {copied ? "Скопировано" : "Копировать"}
          </button>
        </div>
      ) : null}
    </section>
  );
}

function ArchiveWorkspace({
  mode,
  filter,
  selectedId,
  materials,
  tracks,
  groups,
  allTopicOptions,
  onAddCategory,
  onModeChange,
  onFilterChange,
  onSelect,
  onUpdateMaterial,
  onUpdateTrack,
  onDelete
}: {
  mode: ArchiveMode;
  filter: ArchiveFilter;
  selectedId: string | null;
  materials: Material[];
  tracks: LearningTrack[];
  groups: TrainingGroup[];
  allTopicOptions: string[];
  onAddCategory: (name: string) => Promise<string | null>;
  onModeChange: (mode: ArchiveMode) => void;
  onFilterChange: (filter: ArchiveFilter) => void;
  onSelect: (id: string | null) => void;
  onUpdateMaterial: (id: string, payload: Partial<Material>) => Promise<boolean>;
  onUpdateTrack: (id: string, payload: Partial<LearningTrack>) => Promise<boolean>;
  onDelete: (collectionName: "materials" | "tracks", id: string) => Promise<void>;
}) {
  const list =
    mode === "tracks"
      ? tracks
      : materials.filter((material) => material.tab === mode);

  const filteredList = list.filter((item) => {
    if (filter === "active") return !item.archived;
    if (filter === "archived") return Boolean(item.archived);
    return true;
  });

  const selectedTrack =
    mode === "tracks"
      ? tracks.find((track) => track.id === selectedId)
      : undefined;
  const selectedMaterial =
    mode !== "tracks"
      ? materials.find((material) => material.id === selectedId)
      : undefined;

  return (
    <div className="grid gap-5 lg:grid-cols-[22rem_1fr]">
      <aside className="rounded-xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
        <div className="grid gap-2">
          <PillButton
            active={mode === "webinars"}
            icon={<GraduationCap size={16} />}
            label="Архив Видеотеки"
            onClick={() => onModeChange("webinars")}
          />
          <PillButton
            active={mode === "knowledge"}
            icon={<BookOpen size={16} />}
            label="Архив базы знаний"
            onClick={() => onModeChange("knowledge")}
          />
          <PillButton
            active={mode === "tracks"}
            icon={<FolderOpen size={16} />}
            label="Архив обучающих треков"
            onClick={() => onModeChange("tracks")}
          />
        </div>
        <div className="mt-4 grid grid-cols-3 gap-2">
          {[
            ["active", "Активные"],
            ["archived", "Архив"],
            ["all", "Все"]
          ].map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => onFilterChange(value as ArchiveFilter)}
              className={`rounded-lg px-3 py-2 text-xs font-medium ${
                filter === value
                  ? "bg-[#ea6a00] text-white"
                  : "bg-slate-100 text-slate-600"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="mt-4 max-h-[60vh] space-y-2 overflow-y-auto">
          {filteredList.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              className={`w-full rounded-lg border p-3 text-left transition ${
                selectedId === item.id
                  ? "border-[#ea6a00] bg-orange-50"
                  : "border-slate-200 bg-white hover:bg-slate-50"
              }`}
            >
              <span className="block text-sm font-semibold text-slate-900">
                {item.title}
              </span>
              <span className="mt-1 block text-xs text-slate-400">
                {item.createdAt.getTime() > 0 ? formatDate(item.createdAt) : "Дата не указана"} · {item.archived ? "архив" : "активно"}
                {"hiddenFromLibrary" in item && item.hiddenFromLibrary ? mode === "webinars" ? " · скрыт из Видеотеки" : " · скрыт из библиотеки" : ""}
              </span>
            </button>
          ))}
        </div>
      </aside>
      <section className="rounded-xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
        {selectedMaterial ? (
          <MaterialEditor
            key={selectedMaterial.id}
            material={selectedMaterial}
            groups={groups}
            allTopicOptions={allTopicOptions}
            onAddCategory={onAddCategory}
            onUpdate={onUpdateMaterial}
            onDelete={(id) => onDelete("materials", id)}
          />
        ) : selectedTrack ? (
          <TrackEditor
            key={selectedTrack.id}
            track={selectedTrack}
            groups={groups}
            materials={materials}
            onUpdate={onUpdateTrack}
            onDelete={(id) => onDelete("tracks", id)}
          />
        ) : (
          <p className="text-sm text-slate-500">
            Выберите материал или трек в списке слева.
          </p>
        )}
      </section>
    </div>
  );
}

function MaterialEditor({
  material,
  groups,
  allTopicOptions,
  onAddCategory,
  onUpdate,
  onDelete
}: {
  material: Material;
  groups: TrainingGroup[];
  allTopicOptions: string[];
  onAddCategory: (name: string) => Promise<string | null>;
  onUpdate: (id: string, payload: Partial<Material>) => Promise<boolean>;
  onDelete: (id: string) => Promise<void>;
}) {
  const [title, setTitle] = useState(material.title);
  const [hiddenFromLibrary, setHiddenFromLibrary] = useState(material.hiddenFromLibrary ?? false);
  const [audience, setAudience] = useState<ContentAudience>(material.audience ?? { mode: "everyone", roles: [], groupIds: [] });
  const [description, setDescription] = useState(material.description);
  const [tags, setTags] = useState((material.tags ?? []).join(", "));
  const [category, setCategory] = useState(material.category.join(", "));
  const [coverUrl, setCoverUrl] = useState(material.coverUrl ?? "");
  const [coverUploading, setCoverUploading] = useState(false);
  const [url, setUrl] = useState(material.url);
  const [sourceChoice, setSourceChoice] = useState<VideoSource | null>(null);
  const [sourceError, setSourceError] = useState("");
  const [uploading, setUploading] = useState(false);
  const videoSource = sourceChoice ?? videoSourceOf(url);
  const [testUrl, setTestUrl] = useState(material.testUrl ?? "");
  const [format, setFormat] = useState(material.tab === "webinars" ? videoFormat(material.format) : material.format);
  const [duration, setDuration] = useState(material.duration);
  const [speakerName, setSpeakerName] = useState(material.author.name);
  const [speakerCompany, setSpeakerCompany] = useState(
    material.author.company ?? ""
  );
  const [trendingStamp, setTrendingStamp] = useState<TrendingStamp | "">(
    material.trendingStamp ?? ""
  );
  const navigate = useEditorNavigation();
  const payload = { hiddenFromLibrary, audience, title, description, url, testUrl, coverUrl, format, duration,
    category: material.tab === "webinars" ? splitCategories(category, allTopicOptions) : splitList(category), tags: splitList(tags),
    ...(material.tab === "webinars" ? { author: { name: speakerName, company: speakerCompany }, trendingStamp: trendingStamp || null } : {}) };
  const save = useEditorDraft(payload, async () => {
    if (coverUploading) return false;
    if (uploading) { setSourceError("Дождитесь завершения загрузки."); return false; }
    if (material.type === "video" && (sourceChoice !== null || url !== material.url) && !validVideoSource(videoSource, url)) {
      setSourceError(videoSource === "file" ? "Сначала загрузите MP4." : "Введите ссылку на видео.");
      return false;
    }
    return onUpdate(material.id, payload);
  }, () => {
    setSourceChoice(null); setSourceError("");
    setTitle(material.title); setDescription(material.description); setUrl(material.url);
    setHiddenFromLibrary(material.hiddenFromLibrary ?? false); setTestUrl(material.testUrl ?? "");
    setAudience(material.audience ?? { mode: "everyone", roles: [], groupIds: [] });
    setCoverUrl(material.coverUrl ?? ""); setFormat(material.tab === "webinars" ? videoFormat(material.format) : material.format);
    setDuration(material.duration);
    setCategory(material.category.join(", ")); setTags((material.tags ?? []).join(", "));
    setSpeakerName(material.author.name); setSpeakerCompany(material.author.company ?? "");
    setTrendingStamp(material.trendingStamp ?? "");
  });

  return (
    <div className="space-y-4">
      <EditorTitle id={material.id} archived={Boolean(material.archived)} />
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={hiddenFromLibrary} onChange={(event) => setHiddenFromLibrary(event.target.checked)} />
        {material.tab === "webinars" ? "Скрывать из Видеотеки" : "Скрывать из библиотеки"}
      </label>
      <AudiencePicker audience={audience} groups={groups} onChange={setAudience} />
      <div className="grid gap-4 md:grid-cols-2">
        <TextField label="Название" value={title} onChange={setTitle} />
        {material.tab === "webinars" ? (
          <label className="text-sm font-medium text-slate-700">Формат
            <select value={format || "Вебинар"} onChange={(event) => setFormat(event.target.value)}
              className="mt-2 w-full rounded-lg border border-slate-200 px-3 py-2.5 text-slate-900">
              {format && !videoFormats.includes(format as (typeof videoFormats)[number]) ? <option value={format}>{format} (старый формат)</option> : null}
              {videoFormats.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
        ) : <TextField label="Формат" value={format} onChange={setFormat} />}
        <TextField label="Длительность, минут" type="number" value={String(duration)}
          onChange={(value) => setDuration(Number(value))} required />
        {material.type === "video" ? <VideoSourceField source={videoSource} value={url} uploading={uploading} error={sourceError}
          onBusy={setUploading}
          onSourceChange={(source) => {
            setSourceChoice(source);
            setSourceError("");
            setUrl(source === videoSourceOf(material.url) ? material.url : "");
          }}
          onChange={(value) => { setSourceError(""); setUrl(value); }} />
          : <TextField label="URL" value={url} onChange={setUrl} />}
        <TextField
          label="Ссылка на тестирование"
          value={testUrl}
          onChange={setTestUrl}
        />
        <CoverField label={material.type === "video" ? "Обложка видео" : "Обложка"} value={coverUrl} onChange={setCoverUrl} onBusy={setCoverUploading} />
        {material.tab === "webinars" ? <CategoryPicker value={category} options={allTopicOptions}
          onChange={setCategory} onAdd={onAddCategory} /> : <TextField label="Темы" value={category} onChange={setCategory} />}
        <TextField label="Теги" value={tags} onChange={setTags} />
        {material.tab === "webinars" ? (
          <>
            <TextField
              label="Автор / Спикер"
              value={speakerName}
              onChange={setSpeakerName}
            />
            <TextField
              label="Компания / Организатор"
              value={speakerCompany}
              onChange={setSpeakerCompany}
            />
            <label className="text-sm font-medium text-slate-700">
              Метка на обложке
              <select
                value={trendingStamp}
                onChange={(event) =>
                  setTrendingStamp(event.target.value as TrendingStamp | "")
                }
                className="mt-2 w-full rounded-lg border border-slate-200 px-3 py-2.5 text-slate-900 outline-none transition focus:border-[#ea6a00] focus:ring-2 focus:ring-orange-100"
              >
                <option value="">Без штампа</option>
                {trendingStampOptions.map((stamp) => (
                  <option key={stamp} value={stamp}>
                    {stamp}
                  </option>
                ))}
              </select>
            </label>
          </>
        ) : null}
        <label className="text-sm font-medium text-slate-700 md:col-span-2">
          Описание
          <textarea
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            rows={5}
            className="mt-2 w-full resize-none rounded-lg border border-slate-200 px-3 py-2.5 text-slate-900 outline-none transition focus:border-[#ea6a00] focus:ring-2 focus:ring-orange-100"
          />
        </label>
      </div>
      <EditorActions
        archived={Boolean(material.archived)}
        saveDisabled={coverUploading}
        onSave={() => void save()}
        onArchive={() => navigate(() => void onUpdate(material.id, { archived: !material.archived }))}
        onDelete={() => navigate(() => void onDelete(material.id))}
      />
    </div>
  );
}

function TrackEditor({
  track,
  groups,
  materials,
  onUpdate,
  onDelete
}: {
  track: LearningTrack;
  groups: TrainingGroup[];
  materials: Material[];
  onUpdate: (id: string, payload: Partial<LearningTrack>) => Promise<boolean>;
  onDelete: (id: string) => Promise<void>;
}) {
  const [title, setTitle] = useState(track.title);
  const [description, setDescription] = useState(track.description);
  const [tags, setTags] = useState((track.tags ?? []).join(", "));
  const [coverUrl, setCoverUrl] = useState(track.coverUrl ?? "");
  const [coverUploading, setCoverUploading] = useState(false);
  const [testUrl, setTestUrl] = useState(track.testUrl ?? "");
  const [selectedIds, setSelectedIds] = useState(track.materialIds);
  const [audience, setAudience] = useState<ContentAudience>(track.audience ?? { mode: "everyone", roles: [], groupIds: [] });
  const [infoBlocks, setInfoBlocks] = useState(track.infoBlocks ?? []);
  const navigate = useEditorNavigation();
  const payload = { title, description, coverUrl, testUrl, tags: splitList(tags), materialIds: selectedIds, infoBlocks, audience };
  const save = useEditorDraft(payload, () => coverUploading ? Promise.resolve(false) : onUpdate(track.id, payload), () => {
    setTitle(track.title); setDescription(track.description); setCoverUrl(track.coverUrl ?? "");
    setTestUrl(track.testUrl ?? ""); setTags((track.tags ?? []).join(", "));
    setSelectedIds(track.materialIds); setInfoBlocks(track.infoBlocks ?? []);
    setAudience(track.audience ?? { mode: "everyone", roles: [], groupIds: [] });
  });

  function toggleMaterial(id: string) {
    setSelectedIds((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id]
    );
  }

  function moveMaterial(from: number, to: number) {
    setSelectedIds((current) => {
      const next = [...current];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }

  return (
    <div className="space-y-4">
      <EditorTitle id={track.id} archived={Boolean(track.archived)} />
      <div className="grid gap-4 md:grid-cols-2">
        <TextField label="Название" value={title} onChange={setTitle} />
        <CoverField label="Обложка трека" value={coverUrl} onChange={setCoverUrl} onBusy={setCoverUploading} />
        <TextField
          label="Ссылка на тестирование"
          value={testUrl}
          onChange={setTestUrl}
        />
        <TextField label="Теги" value={tags} onChange={setTags} />
        <label className="text-sm font-medium text-slate-700 md:col-span-2">
          Описание
          <textarea
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            rows={4}
            className="mt-2 w-full resize-none rounded-lg border border-slate-200 px-3 py-2.5 text-slate-900 outline-none transition focus:border-[#ea6a00] focus:ring-2 focus:ring-orange-100"
          />
        </label>
      </div>
      <AudiencePicker audience={audience} groups={groups} onChange={setAudience} />
      <TrackMaterialPicker
        materials={materials}
        selectedIds={selectedIds}
        onToggle={toggleMaterial}
        onMove={moveMaterial}
      />
      <TrackInfoEditor blocks={infoBlocks} materialIds={selectedIds} materials={materials} onChange={setInfoBlocks} />
      <TrackPreview track={{ ...track, ...payload }} materials={materials} />
      <EditorActions
        archived={Boolean(track.archived)}
        saveDisabled={coverUploading}
        onSave={() => void save()}
        onArchive={() => navigate(() => void onUpdate(track.id, { archived: !track.archived }))}
        onDelete={() => navigate(() => void onDelete(track.id))}
      />
    </div>
  );
}


function AudiencePicker({ audience, groups, onChange }: {
  audience: ContentAudience;
  groups: TrainingGroup[];
  onChange: (audience: ContentAudience) => void;
}) {
  const [groupSearch, setGroupSearch] = useState("");
  const matchingGroups = groups.filter((group) => matchesAdminSearch(groupSearch, group.name, group.officeId));
  return <fieldset className="min-w-0 rounded-lg border border-slate-200 p-4">
    <legend className="px-1 text-sm font-semibold text-slate-800">Доступ к контенту</legend>
    <label className="block text-sm text-slate-700">Показывать
      <select value={audience.mode} onChange={(event) => {
        const mode = event.target.value as ContentAudience["mode"];
        onChange({
          mode,
          roles: mode === "restricted" && audience.mode === "restricted" ? audience.roles : [],
          groupIds: mode === "everyone" || audience.mode === "everyone" ? [] : audience.groupIds
        });
      }}
        className="mt-2 w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-slate-900">
        <option value="everyone">Всем сотрудникам (без внешних)</option>
        <option value="staff_and_groups">Всем сотрудникам + выбранным группам</option>
        <option value="restricted">Выбранным ролям или группам</option>
      </select>
    </label>
    {audience.mode !== "everyone" ? <div className="mt-4 space-y-4">
      {audience.mode === "restricted" ? <div>
        <p className="text-sm font-medium text-slate-700">Роли</p>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
          {AUDIENCE_ROLES.map((role) => <label key={role} className="inline-flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={audience.roles.includes(role)} className="accent-[#ea6a00]"
              onChange={(event) => onChange({ ...audience, roles: event.target.checked
                ? [...audience.roles, role] : audience.roles.filter((item) => item !== role) })} />
            {TRAINING_ROLE_LABELS[role]}
          </label>)}
        </div>
      </div> : null}
      {groups.length ? <div>
        <p className="text-sm font-medium text-slate-700">Группы</p>
        <div className="mt-2"><AdminListSearch label="Поиск по группам" value={groupSearch} onChange={setGroupSearch} /></div>
        <div className="mt-2 max-h-44 space-y-2 overflow-y-auto">
          {matchingGroups.map((group) => <label key={group.id} className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={audience.groupIds.includes(group.id)} disabled={group.archived}
              className="accent-[#ea6a00]" onChange={(event) => onChange({ ...audience, groupIds: event.target.checked
                ? [...audience.groupIds, group.id] : audience.groupIds.filter((id) => id !== group.id) })} />
            {group.name}{group.archived ? " · архив" : ""}
          </label>)}
          {!matchingGroups.length ? <p className="text-sm text-slate-500">Группы не найдены.</p> : null}
        </div>
      </div> : null}
      {audience.mode === "restricted" ? <p className="text-xs text-slate-500">Достаточно совпадения одной роли или группы. Если ничего не выбрать, контент увидит только администратор.</p> : null}
      <p className="text-xs text-slate-500">Трек не показывается ученику, если хотя бы один его материал ему недоступен.</p>
    </div> : null}
  </fieldset>;
}

function FormHeader({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="text-lg font-semibold text-slate-950">{title}</h3>
      <button
        type="button"
        onClick={onBack}
        className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50"
      >
        Назад
      </button>
    </div>
  );
}

function EditorTitle({ id, archived }: { id: string; archived: boolean }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="font-mono text-xs text-slate-400">{id}</p>
      <span
        className={`rounded-full px-2.5 py-1 text-xs font-medium ${
          archived
            ? "bg-amber-100 text-amber-700"
            : "bg-emerald-100 text-emerald-700"
        }`}
      >
        {archived ? "В архиве" : "Активно"}
      </span>
    </div>
  );
}

function EditorActions({
  archived,
  saveDisabled,
  onSave,
  onArchive,
  onDelete
}: {
  archived: boolean;
  saveDisabled?: boolean;
  onSave: () => void;
  onArchive: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-4">
      <ActionButton icon={<Save size={15} />} label="Сохранить" onClick={onSave} disabled={saveDisabled} />
      <ActionButton
        icon={archived ? <RotateCcw size={15} /> : <Archive size={15} />}
        label={archived ? "Вернуть" : "В архив"}
        onClick={onArchive}
      />
      <ActionButton
        danger
        icon={<Trash2 size={15} />}
        label="Удалить"
        onClick={onDelete}
      />
    </div>
  );
}

function SubmitButton({
  isSubmitting,
  label
}: {
  isSubmitting: boolean;
  label: string;
}) {
  return (
    <button
      type="submit"
      disabled={isSubmitting}
      className="mt-5 inline-flex items-center justify-center gap-2 rounded-lg bg-[#ea6a00] px-5 py-2.5 text-sm font-medium text-white transition hover:bg-[#d85f00] disabled:cursor-not-allowed disabled:opacity-60"
    >
      <PlusCircle size={16} />
      {isSubmitting ? "Сохранение..." : label}
    </button>
  );
}

function PillButton({
  active,
  icon,
  label,
  onClick
}: {
  active: boolean;
  icon: ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2.5 text-sm font-medium transition ${
        active
          ? "bg-[#ea6a00] text-white shadow-sm"
          : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50"
      }`}
    >
      {icon}
      {label}
    </button>
  );
}

function ActionButton({
  icon,
  label,
  onClick,
  danger,
  disabled
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition disabled:opacity-50 ${
        danger
          ? "bg-red-50 text-red-700 hover:bg-red-100"
          : "bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50"
      }`}
    >
      {icon}
      {label}
    </button>
  );
}

function splitList(value: string) {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function splitCategories(value: string, options: string[]) {
  const canonical = new Map(options.map((name) => [categoryKey(name), name]));
  const selected = new Map<string, string>();
  for (const item of splitList(value)) {
    const name = normalizeCategory(item);
    if (name) selected.set(categoryKey(name), canonical.get(categoryKey(name)) ?? name);
  }
  return [...selected.values()];
}

function CategoryPicker({ value, options, onChange, onAdd }: {
  value: string;
  options: string[];
  onChange: (value: string) => void;
  onAdd: (name: string) => Promise<string | null>;
}) {
  const [newName, setNewName] = useState("");
  const [adding, setAdding] = useState(false);
  const selected = splitCategories(value, options);

  function toggle(name: string) {
    const next = selected.some((item) => categoryKey(item) === categoryKey(name))
      ? selected.filter((item) => categoryKey(item) !== categoryKey(name))
      : [...selected, name];
    onChange(next.join(", "));
  }

  async function add() {
    if (!normalizeCategory(newName)) return;
    setAdding(true);
    try {
      const name = await onAdd(newName);
      if (name && !selected.some((item) => categoryKey(item) === categoryKey(name))) {
        onChange([...selected, name].join(", "));
      }
      if (name) setNewName("");
    } finally {
      setAdding(false);
    }
  }

  return (
    <fieldset className="min-w-0 rounded-lg border border-slate-200 p-3 md:col-span-2">
      <legend className="px-1 text-sm font-medium text-slate-700">Тематики / категории</legend>
      <div className="flex max-h-40 flex-wrap gap-2 overflow-y-auto">
        {options.map((name) => (
          <label key={categoryKey(name)} className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-200 px-2 py-1 text-sm text-slate-700">
            <input type="checkbox" checked={selected.some((item) => categoryKey(item) === categoryKey(name))}
              onChange={() => toggle(name)} className="accent-[#ea6a00]" />{name}
          </label>
        ))}
      </div>
      <div className="mt-3 flex gap-2">
        <input value={newName} onChange={(event) => setNewName(event.target.value)}
          placeholder="Новая категория" maxLength={100} className="min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm" />
        <button type="button" onClick={() => void add()} disabled={adding || !newName.trim()}
          className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-[#b85300] disabled:opacity-50">Добавить</button>
      </div>
    </fieldset>
  );
}

type TextFieldProps = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  placeholder?: string;
  list?: string;
  required?: boolean;
  disabled?: boolean;
};

function TextField({
  label,
  value,
  onChange,
  type = "text",
  placeholder,
  list,
  required,
  disabled
}: TextFieldProps) {
  return (
    <label className="text-sm font-medium text-slate-700">
      {label}
      <input
        type={type}
        value={value}
        placeholder={placeholder}
        list={list}
        required={required}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className="mt-2 w-full rounded-lg border border-slate-200 px-3 py-2.5 text-slate-900 outline-none transition focus:border-[#ea6a00] focus:ring-2 focus:ring-orange-100 disabled:bg-slate-50 disabled:text-slate-500"
      />
    </label>
  );
}
