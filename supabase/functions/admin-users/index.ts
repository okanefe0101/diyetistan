// Supabase Edge Function: admin-users
// Yönetim sayfasının kullanıcı işlemleri. Yalnızca admin rolündeki kullanıcı çağırabilir.
// service_role anahtarı yalnızca ortam değişkeninden okunur (Supabase bunu otomatik tanımlar).
//
// Action'lar:
// - { action: "reset_password", user_id: "<uuid>", password?: "<yeni şifre>" }
//   password verilmezse rastgele şifre üretilir ve yanıtta bir kez döner.
// - { action: "create_user", username: "<kullanıcı adı>", password?: "<şifre>" }
//   E-posta onaylı (email_confirm: true) hesap açar, hiçbir mail gitmez.
//   Ad-soyad buradan girilmez: kullanıcı Ayarlar'dan kendisi girer (zorunlu).
//   password verilmezse rastgele şifre üretilir ve yanıtta bir kez döner.
// - { action: "update_full_name", user_id: "<uuid>", first_name: "<ad>", last_name: "<soyad>" }
//   Ad ve soyadı sunucuda üç yere yazar: user_data.data.profile (name/surname), profiles.full_name
//   ve auth kullanıcısının user_metadata.admin_name (sürüm işareti: { name, surname, at }).
//   Kullanıcının açık/sonraki oturumu, işareti görünce ad-soyadı yerelinde günceller (presence.js).
// - { action: "list_users" }
//   Tüm kullanıcıların devre dışı durumunu döner: { ok: true, users: [{ user_id, disabled }] }.
// - { action: "set_disabled", user_id: "<uuid>", disabled: true | false }
//   Hesabı devre dışı bırakır (Supabase ban; geri alınabilir, veriler korunur) ya da yeniden etkinleştirir.
// - { action: "delete_user", user_id: "<uuid>", confirm_username: "<kullanıcı adı>" }
//   Hesabı kalıcı siler (geri alınamaz). Yazılan kullanıcı adı sunucuda hesabın e-postasıyla doğrulanır.
//   user_data ve profiles satırları, auth.users'a bağlı yabancı anahtarın ON DELETE CASCADE kuralıyla silinir.
//   set_disabled ve delete_user kendi hesabına ve admin rolündeki hesaplara uygulanmaz.
// - { action: "send_notification", title: "<başlık>", message: "<mesaj>", user_ids: ["<uuid>", ...] | all: true }
//   Pop-up bildirim kaydeder (notifications tablosu). Hedef açıkça belirtilmelidir: ya bir ya da daha fazla
//   kullanıcı (user_ids; her hedefe ayrı satır yazılır, tekrarlar atılır, tek insert ile hepsi ya da hiçbiri)
//   ya da herkes (all: true); ikisi birden ya da hiçbiri geçersizdir. Eski tek hedefli biçim (user_id) de
//   user_ids: [user_id] ile aynı kabul edilir. Başlık en fazla 80, mesaj en fazla 500 karakter.
//   Kullanıcılar bildirimi list_pending_notifications / dismiss_notification RPC'leriyle alır.
// - { action: "get_user_data", user_id: "<uuid>" }
//   Yalnızca okur. Kullanıcının kayıtlarını döner: { ok: true, data: { profile, goals, weights, days } }.
//   Ad-soyad, şablonlar ve uygulama ayarları dönmez. Kayıt yoksa data: null.
// - { action: "list_feedback", status?: "yeni" | "okundu" | "tamamlandi", kind?: "oneri" | "hata" | "urun" }
//   Kullanıcı önerilerini (feedback tablosu) yeniden eskiye döner:
//   { ok: true, items: [{ id, user_id, full_name, kind, message, status, created_at }], new_count, truncated }.
//   En çok 500 kayıt döner (truncated: true ise daha fazlası vardır); new_count durumu "yeni" olanların toplamıdır.
//   status / kind verilirse yalnızca onlar listelenir. Salt okunur.
// - { action: "update_feedback", id: "<uuid>", status: "yeni" | "okundu" | "tamamlandi" }
//   Önerinin yalnızca durumunu değiştirir. Kayıt yoksa 404.
// - { action: "delete_feedback", id: "<uuid>" }
//   Öneriyi kalıcı siler (geri alınamaz). Kayıt yoksa 404.
// - { action: "delete_completed_feedback" }
//   Durumu "tamamlandi" olan TÜM önerileri tek sorguyla kalıcı siler (geri alınamaz): { ok: true, deleted: <sayı> }.
//   Tamamlanan öneri yoksa deleted: 0 döner (hata değildir). Başka duruma dokunmaz.
// - { action: "list_audit_log", audit_action?: "<işlem adı>", from_date?: "YYYY-MM-DD", to_date?: "YYYY-MM-DD" }
//   Denetim kaydını (audit_log tablosu) yeniden eskiye döner: { ok: true, items: [...], truncated }.
//   En çok 500 kayıt döner. Tarihler İstanbul gününe göredir (from_date dahil, to_date dahil). Salt okunur; kayda alınmaz.
//
// Denetim kaydı: create_user, delete_user, set_disabled, reset_password, update_full_name, get_user_data,
// send_notification, update_feedback, delete_feedback, delete_completed_feedback işlemleri audit_log tablosuna yazılır
// (kim, ne zaman, ne, kime, sonuç). Şifre, bildirim/öneri metni, user_data içeriği ve JWT ASLA yazılmaz.
// Yetkisiz (401/403) çağrılar tabloya yazılmaz, yalnızca console.warn ile loglanır.
// get_user_data kaydı veri okunmadan ÖNCE yazılır; yazılamazsa veri verilmez. Diğer işlemlerde kayıt işlemden SONRA
// yazılır; yazılamazsa işlem geri alınmaz, yalnızca console.error yazılır.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const ALLOWED_ORIGIN = Deno.env.get("ALLOWED_ORIGIN") ?? "*";
// config.js'teki emailDomain ile birebir aynı olmalı (config.js herkese açıktır, gizli değildir).
const EMAIL_DOMAIN = "diyetistan.com";

const corsHeaders: Record<string, string> = {
    "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
};

const GENERIC_ERROR = "İşlem tamamlanamadı. Lütfen tekrar dene.";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class HttpError extends Error {
    status: number;
    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

function json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
}

// service_role istemcisi: yalnızca sunucuda, ortam değişkeninden.
// deno-lint-ignore no-explicit-any
let adminClient: any = null;
function admin() {
    if (!adminClient) {
        const url = Deno.env.get("SUPABASE_URL");
        const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
        if (!url || !key) {
            console.error("SUPABASE_URL veya SUPABASE_SERVICE_ROLE_KEY tanımlı değil.");
            throw new HttpError(500, GENERIC_ERROR);
        }
        adminClient = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
    }
    return adminClient;
}

// ---------- Denetim kaydı altyapısı ----------
const AUDITED_ACTIONS = new Set([
    "create_user",
    "delete_user",
    "set_disabled",
    "reset_password",
    "update_full_name",
    "get_user_data",
    "send_notification",
    "update_feedback",
    "delete_feedback",
    "delete_completed_feedback",
]);

// Yalnızca bu tiplerde değer yazılabilir (metin yalnızca doğrulanmış kısa alanlar için kullanılır).
type AuditDetails = Record<string, string | number | boolean | null>;

type AuditCtx = {
    action: string;
    ip: string | null;
    userAgent: string | null;
    targetUserId: string | null;
    targetUsername: string | null;
    details: AuditDetails;
    written: boolean;
};

type Caller = { id: string; audit: AuditCtx | null };

function cleanHeader(value: string | null, max: number): string | null {
    if (!value) {
        return null;
    }
    // deno-lint-ignore no-control-regex
    const s = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
    return s || null;
}

function clientIp(req: Request): string | null {
    const cf = req.headers.get("cf-connecting-ip");
    const xff = req.headers.get("x-forwarded-for");
    return cleanHeader(cf ?? (xff ? xff.split(",")[0] : null), 64);
}

// Kullanıcı adı = e-postanın yerel kısmı (uygulamanın kullanıcı adı tanımıyla aynı).
// deno-lint-ignore no-explicit-any
function usernameOf(user: any): string | null {
    const local = String(user?.email ?? "").split("@")[0].toLowerCase();
    return local ? local.slice(0, 200) : null;
}

// Hedef kullanıcının kimliğini ve o anki kullanıcı adının kopyasını bağlama yazar.
// deno-lint-ignore no-explicit-any
function setAuditUser(caller: Caller, user: any): void {
    if (!caller.audit || !user) {
        return;
    }
    if (typeof user.id === "string") {
        caller.audit.targetUserId = user.id.toLowerCase();
    }
    caller.audit.targetUsername = usernameOf(user);
}

// Kaydı yazar. failClosed: true ise yazılamazsa HttpError(500) fırlatır (yalnızca get_user_data).
// Aksi halde hata yalnızca console.error ile loglanır ve işlem etkilenmez.
async function writeAudit(caller: Caller, outcome: "ok" | "error", status: number, failClosed = false): Promise<void> {
    const a = caller.audit;
    if (!a || a.written) {
        return;
    }
    let failed = false;
    try {
        const { error } = await admin().from("audit_log").insert({
            actor_id: caller.id,
            action: a.action,
            outcome,
            status_code: status,
            target_user_id: a.targetUserId,
            target_username: a.targetUsername,
            details: a.details,
            ip: a.ip,
            user_agent: a.userAgent,
        });
        if (error) {
            console.error("audit_log yazılamadı:", error.message);
            failed = true;
        } else {
            a.written = true;
        }
    } catch (e) {
        console.error("audit_log yazılamadı:", e instanceof Error ? e.message : "bilinmiyor");
        failed = true;
    }
    if (failed && failClosed) {
        throw new HttpError(500, GENERIC_ERROR);
    }
}

// JWT'yi Supabase Auth'a doğrulatır (imza + süre + oturum). Rol, sunucudaki güncel
// kullanıcı kaydından (app_metadata) okunur; istemciden gelen hiçbir şeye güvenilmez.
async function authenticate(req: Request): Promise<{ id: string }> {
    const header = req.headers.get("Authorization") ?? "";
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match) {
        console.warn("admin-users: oturumsuz çağrı (401)");
        throw new HttpError(401, "Oturum doğrulanamadı. Yeniden giriş yap.");
    }
    const { data, error } = await admin().auth.getUser(match[1]);
    if (error || !data?.user) {
        console.warn("admin-users: doğrulanamayan oturum (401)");
        throw new HttpError(401, "Oturum doğrulanamadı. Yeniden giriş yap.");
    }
    if (data.user.app_metadata?.role !== "admin") {
        console.warn("admin-users: yetkisiz çağrı (403), kullanıcı:", data.user.id);
        throw new HttpError(403, "Bu işlem için yetkin yok.");
    }
    return { id: data.user.id };
}

function requireUuid(value: unknown): string {
    if (typeof value !== "string" || !UUID_RE.test(value)) {
        throw new HttpError(400, "Geçersiz istek.");
    }
    return value.toLowerCase();
}

// auth.js'teki toEmail ile aynı normalizasyon (Türkçe harfler sadeleştirilir),
// yalnızca yerel kısmı doğrular ve döner; e-posta burada birleştirilir.
const USERNAME_RE = /^[a-z0-9._-]+$/;
function requireUsername(value: unknown): string {
    const map: Record<string, string> = { ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u" };
    const n = String(value ?? "")
        .trim()
        .toLocaleLowerCase("tr")
        .replace(/[çğıöşü]/g, (c) => map[c] ?? c);
    if (!USERNAME_RE.test(n) || n.length < 2 || n.length > 64) {
        throw new HttpError(400, "Kullanıcı adı yalnızca harf, rakam, nokta, tire ve alt çizgi içerebilir.");
    }
    return n;
}

// Ad / soyad: storage.js'teki NAME_MAX (40) ile aynı sınır; boşluklar tek boşluğa indirilir.
const NAME_MAX = 40;
function requireName(value: unknown, label: string): string {
    const n = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
    if (!n) {
        throw new HttpError(400, label + " boş olamaz.");
    }
    if (n.length > NAME_MAX) {
        throw new HttpError(400, label + " en fazla " + NAME_MAX + " karakter olabilir.");
    }
    // deno-lint-ignore no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(n)) {
        throw new HttpError(400, label + " geçersiz karakter içeriyor.");
    }
    return n;
}

// Şifre: en az 6 karakter; bcrypt sınırı nedeniyle en fazla 72 bayt.
function requirePassword(value: unknown): string {
    if (typeof value !== "string" || value.length < 6 || new TextEncoder().encode(value).length > 72) {
        throw new HttpError(400, "Şifre en az 6 karakter olmalı.");
    }
    return value;
}

// Güçlü rastgele geçici şifre: karışabilecek karakterler (0/O, 1/l/I) yok,
// modulo yanlılığını önlemek için rejection sampling kullanılır.
function generatePassword(length = 12): string {
    const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
    const lower = "abcdefghijkmnpqrstuvwxyz";
    const digits = "23456789";
    const all = upper + lower + digits;
    const limit = 256 - (256 % all.length);
    for (;;) {
        let out = "";
        const buf = new Uint8Array(1);
        while (out.length < length) {
            crypto.getRandomValues(buf);
            if (buf[0] < limit) {
                out += all[buf[0] % all.length];
            }
        }
        // En az bir büyük harf, küçük harf ve rakam içersin (projenin parola kuralı sıkılaşsa da geçsin).
        if (/[A-Z]/.test(out) && /[a-z]/.test(out) && /[0-9]/.test(out)) {
            return out;
        }
    }
}

// Bildirim metni: Postgres char_length ile aynı sayım için kod noktalarına göre ölçülür.
// Başlıkta satır sonu yoktur; mesajda yalnızca satır sonu (\n) serbesttir, diğer kontrol karakterleri reddedilir.
const NOTIFICATION_TITLE_MAX = 80;
const NOTIFICATION_MESSAGE_MAX = 500;
function requireNotificationText(value: unknown, label: string, max: number, allowNewline: boolean): string {
    let n = typeof value === "string" ? value.replace(/\r\n?/g, "\n").trim() : "";
    if (!allowNewline) {
        n = n.replace(/\s+/g, " ");
    }
    if (!n) {
        throw new HttpError(400, label + " boş olamaz.");
    }
    if ([...n].length > max) {
        throw new HttpError(400, label + " en fazla " + max + " karakter olabilir.");
    }
    // deno-lint-ignore no-control-regex
    const bad = allowNewline ? /[\u0000-\u0009\u000b-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/;
    if (bad.test(n)) {
        throw new HttpError(400, label + " geçersiz karakter içeriyor.");
    }
    return n;
}

/* ---------- Action'lar ---------- */
async function resetPassword(caller: Caller, body: Record<string, unknown>): Promise<Response> {
    const userId = requireUuid(body.user_id);
    if (userId === caller.id) {
        throw new HttpError(400, "Kendi şifreni Hesabım penceresinden değiştir.");
    }
    const { data, error } = await admin().auth.admin.getUserById(userId);
    if (error || !data?.user) {
        if (error) {
            console.error("reset_password: kullanıcı alınamadı:", error.message);
        }
        throw new HttpError(404, "Kullanıcı bulunamadı.");
    }
    setAuditUser(caller, data.user);
    if (data.user.app_metadata?.role === "admin") {
        throw new HttpError(403, "Yönetici hesabının şifresi buradan sıfırlanamaz.");
    }
    // Admin şifreyi kendisi yazar; yazılmadıysa güçlü rastgele bir şifre üretilir ve yanıtta bir kez döner.
    let password: string;
    let generated = false;
    if (body.password === undefined || body.password === null || body.password === "") {
        password = generatePassword();
        generated = true;
    } else {
        password = requirePassword(body.password);
    }
    if (caller.audit) {
        caller.audit.details.password_generated = generated;
    }
    const { error: updateError } = await admin().auth.admin.updateUserById(userId, { password });
    if (updateError) {
        // Şifre loglanmaz; yalnızca hata mesajı.
        console.error("reset_password: şifre güncellenemedi:", updateError.message);
        throw new HttpError(500, GENERIC_ERROR);
    }
    // Admin kendi yazdığı şifreyi zaten biliyor; yanıtta yalnızca üretilmişse döner.
    return json(200, generated ? { ok: true, password } : { ok: true });
}

async function createUser(caller: Caller, body: Record<string, unknown>): Promise<Response> {
    const username = requireUsername(body.username);
    const email = username + "@" + EMAIL_DOMAIN;
    if (caller.audit) {
        caller.audit.targetUsername = username;
    }

    let password: string;
    let generated = false;
    if (body.password === undefined || body.password === null || body.password === "") {
        password = generatePassword();
        generated = true;
    } else {
        password = requirePassword(body.password);
    }
    if (caller.audit) {
        caller.audit.details.password_generated = generated;
    }

    const { data, error } = await admin().auth.admin.createUser({
        email,
        password,
        email_confirm: true, // e-posta doğrulaması istenmiyor; hesap doğrudan onaylı açılır.
    });
    if (error) {
        if (error.status === 422 || /already.*(registered|exists)/i.test(error.message)) {
            throw new HttpError(409, "Bu kullanıcı adı zaten kullanılıyor.");
        }
        console.error("create_user: hesap oluşturulamadı:", error.message);
        throw new HttpError(500, GENERIC_ERROR);
    }
    const newUserId = data?.user?.id;
    if (caller.audit && typeof newUserId === "string") {
        caller.audit.targetUserId = newUserId.toLowerCase();
    }
    const result: Record<string, unknown> = { ok: true, user_id: newUserId, username };
    if (generated) {
        result.password = password;
    }
    return json(200, result);
}

async function updateFullName(caller: Caller, body: Record<string, unknown>): Promise<Response> {
    const userId = requireUuid(body.user_id);
    const first = requireName(body.first_name, "Ad");
    const last = requireName(body.last_name, "Soyad");

    const { data: found, error: findError } = await admin().auth.admin.getUserById(userId);
    if (findError || !found?.user) {
        if (findError) {
            console.error("update_full_name: kullanıcı alınamadı:", findError.message);
        }
        throw new HttpError(404, "Kullanıcı bulunamadı.");
    }
    setAuditUser(caller, found.user);

    // 1) user_data.data.profile: yalnızca name/surname değişir, diğer her şey korunur.
    // Oku-değiştir-yaz arasında kullanıcı kayıt yaparsa updated_at değişir; o durumda yeniden denenir.
    let saved = false;
    for (let attempt = 0; attempt < 3 && !saved; attempt++) {
        const { data: row, error: readError } = await admin()
            .from("user_data")
            .select("data, updated_at")
            .eq("user_id", userId)
            .maybeSingle();
        if (readError) {
            console.error("update_full_name: user_data okunamadı:", readError.message);
            throw new HttpError(500, GENERIC_ERROR);
        }
        const d = row?.data;
        if (!d || typeof d !== "object" || Array.isArray(d) || !d.profile || typeof d.profile !== "object") {
            throw new HttpError(409, "Bu kullanıcı henüz uygulamayı kurmamış. Önce kendisi Ayarlar'dan ad-soyadını girmeli.");
        }
        const next = { ...d, profile: { ...d.profile, name: first, surname: last } };
        let query = admin().from("user_data").update({ data: next, updated_at: new Date().toISOString() }).eq("user_id", userId);
        query = row.updated_at === null ? query.is("updated_at", null) : query.eq("updated_at", row.updated_at);
        const { data: updated, error: writeError } = await query.select("user_id");
        if (writeError) {
            console.error("update_full_name: user_data yazılamadı:", writeError.message);
            throw new HttpError(500, GENERIC_ERROR);
        }
        saved = Array.isArray(updated) && updated.length === 1;
    }
    if (!saved) {
        throw new HttpError(409, "Kullanıcının verisi şu anda güncelleniyor. Birkaç saniye sonra tekrar dene.");
    }

    // 2) profiles.full_name (yönetim listesinde görünen ad)
    const fullName = first + " " + last;
    const { error: profileError } = await admin().from("profiles").update({ full_name: fullName }).eq("user_id", userId);
    if (profileError) {
        console.error("update_full_name: profil yazılamadı:", profileError.message);
        throw new HttpError(500, GENERIC_ERROR);
    }

    // 3) Sürüm işareti: açık/sonraki oturumlar ad-soyadı bundan alıp yerelinde günceller.
    const meta = {
        ...(found.user.user_metadata ?? {}),
        admin_name: { name: first, surname: last, at: new Date().toISOString() },
    };
    const { error: metaError } = await admin().auth.admin.updateUserById(userId, { user_metadata: meta });
    if (metaError) {
        console.error("update_full_name: işaret yazılamadı:", metaError.message);
        throw new HttpError(500, GENERIC_ERROR);
    }
    return json(200, { ok: true, full_name: fullName });
}

// Devre dışı: Supabase "ban" ile (banned_until ileri bir tarihte). Süresiz yerine 100 yıl kullanılır.
const BAN_FOREVER = "876000h";
// deno-lint-ignore no-explicit-any
function isBanned(u: any): boolean {
    const until = u?.banned_until;
    if (!until) {
        return false;
    }
    const t = Date.parse(until);
    return Number.isFinite(t) && t > Date.now();
}

async function listUsers(_caller: Caller, _body: Record<string, unknown>): Promise<Response> {
    const perPage = 1000;
    const users: { user_id: string; disabled: boolean }[] = [];
    for (let page = 1; page <= 20; page++) {
        const { data, error } = await admin().auth.admin.listUsers({ page, perPage });
        if (error) {
            console.error("list_users: kullanıcılar alınamadı:", error.message);
            throw new HttpError(500, GENERIC_ERROR);
        }
        const batch = data?.users ?? [];
        for (const u of batch) {
            users.push({ user_id: u.id, disabled: isBanned(u) });
        }
        if (batch.length < perPage) {
            break;
        }
    }
    return json(200, { ok: true, users });
}

// Devre dışı bırakma / silme için hedef kullanıcıyı doğrular: var olmalı, kendisi ya da admin olmamalı.
async function loadManageableTarget(caller: Caller, userId: string, selfMessage: string, adminMessage: string, logName: string) {
    if (userId === caller.id) {
        throw new HttpError(400, selfMessage);
    }
    const { data, error } = await admin().auth.admin.getUserById(userId);
    if (error || !data?.user) {
        if (error) {
            console.error(logName + ": kullanıcı alınamadı:", error.message);
        }
        throw new HttpError(404, "Kullanıcı bulunamadı.");
    }
    setAuditUser(caller, data.user);
    if (data.user.app_metadata?.role === "admin") {
        throw new HttpError(403, adminMessage);
    }
    return data.user;
}

async function setDisabled(caller: Caller, body: Record<string, unknown>): Promise<Response> {
    const userId = requireUuid(body.user_id);
    if (typeof body.disabled !== "boolean") {
        throw new HttpError(400, "Geçersiz istek.");
    }
    if (caller.audit) {
        caller.audit.details.disabled = body.disabled;
    }
    await loadManageableTarget(
        caller,
        userId,
        "Kendi hesabını devre dışı bırakamazsın.",
        "Yönetici hesabı devre dışı bırakılamaz.",
        "set_disabled",
    );
    const { error } = await admin().auth.admin.updateUserById(userId, {
        ban_duration: body.disabled ? BAN_FOREVER : "none",
    });
    if (error) {
        console.error("set_disabled: güncellenemedi:", error.message);
        throw new HttpError(500, GENERIC_ERROR);
    }
    return json(200, { ok: true, disabled: body.disabled });
}

async function deleteUser(caller: Caller, body: Record<string, unknown>): Promise<Response> {
    const userId = requireUuid(body.user_id);
    const user = await loadManageableTarget(
        caller,
        userId,
        "Kendi hesabını silemezsin.",
        "Yönetici hesabı silinemez.",
        "delete_user",
    );
    // Onay: yazılan kullanıcı adı, hesabın gerçek kullanıcı adıyla (e-postanın yerel kısmı) eşleşmeli.
    const actual = String(user.email ?? "").split("@")[0].toLowerCase();
    let typed = "";
    try {
        typed = requireUsername(body.confirm_username);
    } catch {
        typed = "";
    }
    if (!actual || typed !== actual) {
        throw new HttpError(400, "Yazdığın kullanıcı adı eşleşmiyor.");
    }
    // Kalıcı silme (soft delete değil). Bağlı satırlar yabancı anahtar CASCADE kurallarıyla silinir.
    const { error } = await admin().auth.admin.deleteUser(userId, false);
    if (error) {
        console.error("delete_user: silinemedi:", error.message);
        throw new HttpError(500, GENERIC_ERROR);
    }
    return json(200, { ok: true });
}

// Tek istekte en fazla bu kadar hedef kabul edilir (bozuk isteğin fonksiyonu yormasını engeller; arayüzde sınır yoktur).
const NOTIFICATION_TARGETS_MAX = 500;
const NOTIFICATION_LOOKUP_CHUNK = 100; // .in() sorgusunun URL'si uzamasın diye parça parça doğrulanır

async function sendNotification(caller: Caller, body: Record<string, unknown>): Promise<Response> {
    const title = requireNotificationText(body.title, "Başlık", NOTIFICATION_TITLE_MAX, false);
    const message = requireNotificationText(body.message, "Mesaj", NOTIFICATION_MESSAGE_MAX, true);
    // Denetim kaydına yalnızca başlık girer; mesaj metni ASLA yazılmaz.
    if (caller.audit) {
        caller.audit.details.title = title;
    }

    // Hedef açık olmalı: bir ya da daha fazla kullanıcı (user_ids) XOR herkes (all: true).
    // Hedefsiz istek yanlışlıkla herkese gitmez. Eski tek hedefli biçim (user_id) user_ids: [user_id] sayılır.
    if (body.all !== undefined && typeof body.all !== "boolean") {
        throw new HttpError(400, "Geçersiz istek.");
    }
    const toAll = body.all === true;
    const hasIds = body.user_ids !== undefined && body.user_ids !== null;
    const hasSingle = body.user_id !== undefined && body.user_id !== null;
    if (hasIds && hasSingle) {
        throw new HttpError(400, "Geçersiz istek.");
    }
    const hasUsers = hasIds || hasSingle;
    if (hasUsers === toAll) {
        throw new HttpError(400, "Geçersiz istek.");
    }

    if (caller.audit) {
        caller.audit.details.all = toAll;
        caller.audit.details.recipient_count = null;
    }
    let targets: (string | null)[] = [null]; // null: herkese
    if (hasUsers) {
        const raw: unknown[] = hasIds ? (Array.isArray(body.user_ids) ? body.user_ids : []) : [body.user_id];
        if (raw.length < 1 || raw.length > NOTIFICATION_TARGETS_MAX) {
            throw new HttpError(400, "Geçersiz istek.");
        }
        const ids = Array.from(new Set(raw.map((v) => requireUuid(v).toLowerCase())));
        // Hedeflerin hepsi var olmalı; biri bile yoksa hiçbiri gönderilmez.
        const found = new Set<string>();
        for (let i = 0; i < ids.length; i += NOTIFICATION_LOOKUP_CHUNK) {
            const chunk = ids.slice(i, i + NOTIFICATION_LOOKUP_CHUNK);
            const { data, error } = await admin().from("profiles").select("user_id").in("user_id", chunk);
            if (error) {
                console.error("send_notification: kullanıcılar doğrulanamadı:", error.message);
                throw new HttpError(500, GENERIC_ERROR);
            }
            for (const row of data ?? []) {
                found.add(String((row as { user_id: string }).user_id).toLowerCase());
            }
        }
        if (ids.some((id) => !found.has(id))) {
            throw new HttpError(404, "Kullanıcı bulunamadı.");
        }
        targets = ids;
        if (caller.audit) {
            caller.audit.details.recipient_count = ids.length;
            if (ids.length === 1) {
                // Tek alıcıda "kime" bilgisi de yazılır (en iyi çaba; başarısızlık gönderimi etkilemez).
                caller.audit.targetUserId = ids[0];
                try {
                    const { data: one } = await admin().auth.admin.getUserById(ids[0]);
                    setAuditUser(caller, one?.user);
                } catch {
                    // kullanıcı adı kopyası alınamadı; kayıt yine de yazılır
                }
            }
        }
    }

    const rows = targets.map((t) => ({ title, message, target_user_id: t, created_by: caller.id }));
    const { error: insertError } = await admin().from("notifications").insert(rows);
    if (insertError) {
        console.error("send_notification: kaydedilemedi:", insertError.message);
        throw new HttpError(500, GENERIC_ERROR);
    }
    return json(200, { ok: true, count: rows.length });
}

// Yönetim sayfasındaki "Kayıtları gör" için salt okunur veri. Hiçbir şey yazmaz.
// Yalnızca kayıt görünümünün ihtiyaç duyduğu alanlar döner.
const RECORD_PROFILE_KEYS = ["age", "gender", "activity", "height", "startWeight", "targetWeight"];

function plainObject(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

async function getUserData(caller: Caller, body: Record<string, unknown>): Promise<Response> {
    const userId = requireUuid(body.user_id);
    const { data: found, error: userError } = await admin().auth.admin.getUserById(userId);
    if (userError || !found?.user) {
        if (userError) {
            console.error("get_user_data: kullanıcı alınamadı:", userError.message);
        }
        throw new HttpError(404, "Kullanıcı bulunamadı.");
    }
    setAuditUser(caller, found.user);
    // Görüntüleme kaydı veri okunmadan ÖNCE yazılır. Yazılamazsa HttpError(500) fırlar ve veri verilmez.
    await writeAudit(caller, "ok", 200, true);
    const { data: row, error } = await admin().from("user_data").select("data, updated_at").eq("user_id", userId).maybeSingle();
    if (error) {
        console.error("get_user_data: veri alınamadı:", error.message);
        throw new HttpError(500, GENERIC_ERROR);
    }
    if (!row?.data) {
        return json(200, { ok: true, data: null, updated_at: null });
    }
    const stored = plainObject(row.data);
    const storedProfile = plainObject(stored.profile);
    const profile: Record<string, unknown> = {};
    for (const key of RECORD_PROFILE_KEYS) {
        profile[key] = storedProfile[key] ?? null;
    }
    return json(200, {
        ok: true,
        updated_at: row.updated_at ?? null,
        data: {
            version: stored.version ?? null,
            profile,
            goals: plainObject(stored.goals),
            weights: Array.isArray(stored.weights) ? stored.weights : [],
            days: plainObject(stored.days),
        },
    });
}

// Kullanıcı önerileri (feedback tablosu). Tabloyu yalnızca service_role okur/günceller/siler;
// kayıtları kullanıcı submit_feedback RPC'siyle oluşturur. Değerler SQL'deki kısıtlarla aynıdır.
const FEEDBACK_KINDS = ["oneri", "hata", "urun"];
const FEEDBACK_STATUSES = ["yeni", "okundu", "tamamlandi"];
const FEEDBACK_LIST_MAX = 500;

function optionalChoice(value: unknown, allowed: string[]): string | null {
    if (value === undefined || value === null) {
        return null;
    }
    if (typeof value !== "string" || !allowed.includes(value)) {
        throw new HttpError(400, "Geçersiz istek.");
    }
    return value;
}

async function listFeedback(_caller: Caller, body: Record<string, unknown>): Promise<Response> {
    const status = optionalChoice(body.status, FEEDBACK_STATUSES);
    const kind = optionalChoice(body.kind, FEEDBACK_KINDS);

    let query = admin()
        .from("feedback")
        .select("id, user_id, kind, message, status, created_at")
        .order("created_at", { ascending: false })
        .limit(FEEDBACK_LIST_MAX + 1);
    if (status) {
        query = query.eq("status", status);
    }
    if (kind) {
        query = query.eq("kind", kind);
    }
    const { data, error } = await query;
    if (error) {
        console.error("list_feedback: öneriler alınamadı:", error.message);
        throw new HttpError(500, GENERIC_ERROR);
    }
    const rows: Record<string, unknown>[] = Array.isArray(data) ? data : [];
    const truncated = rows.length > FEEDBACK_LIST_MAX;
    const page = truncated ? rows.slice(0, FEEDBACK_LIST_MAX) : rows;

    // Listede görünen ad: profiles.full_name (parça parça sorgulanır).
    const names = new Map<string, string>();
    const userIds = Array.from(new Set(page.map((r) => String(r.user_id))));
    for (let i = 0; i < userIds.length; i += NOTIFICATION_LOOKUP_CHUNK) {
        const chunk = userIds.slice(i, i + NOTIFICATION_LOOKUP_CHUNK);
        const { data: profiles, error: profileError } = await admin().from("profiles").select("user_id, full_name").in("user_id", chunk);
        if (profileError) {
            console.error("list_feedback: profiller alınamadı:", profileError.message);
            throw new HttpError(500, GENERIC_ERROR);
        }
        for (const p of profiles ?? []) {
            const row = p as { user_id: string; full_name: string | null };
            if (row.full_name) {
                names.set(String(row.user_id), row.full_name);
            }
        }
    }

    const { count, error: countError } = await admin().from("feedback").select("id", { count: "exact", head: true }).eq("status", "yeni");
    if (countError) {
        console.error("list_feedback: sayı alınamadı:", countError.message);
        throw new HttpError(500, GENERIC_ERROR);
    }

    const items = page.map((r) => ({
        id: r.id,
        user_id: r.user_id,
        full_name: names.get(String(r.user_id)) ?? null,
        kind: r.kind,
        message: r.message,
        status: r.status,
        created_at: r.created_at,
    }));
    return json(200, { ok: true, items, new_count: count ?? 0, truncated });
}

async function updateFeedback(caller: Caller, body: Record<string, unknown>): Promise<Response> {
    const id = requireUuid(body.id);
    const status = optionalChoice(body.status, FEEDBACK_STATUSES);
    if (!status) {
        throw new HttpError(400, "Geçersiz istek.");
    }
    if (caller.audit) {
        caller.audit.details.feedback_id = id;
        caller.audit.details.status = status;
    }
    const { data, error } = await admin().from("feedback").update({ status }).eq("id", id).select("id");
    if (error) {
        console.error("update_feedback: güncellenemedi:", error.message);
        throw new HttpError(500, GENERIC_ERROR);
    }
    if (!Array.isArray(data) || data.length !== 1) {
        throw new HttpError(404, "Öneri bulunamadı.");
    }
    return json(200, { ok: true, status });
}

async function deleteFeedback(caller: Caller, body: Record<string, unknown>): Promise<Response> {
    const id = requireUuid(body.id);
    if (caller.audit) {
        caller.audit.details.feedback_id = id;
    }
    const { data, error } = await admin().from("feedback").delete().eq("id", id).select("id");
    if (error) {
        console.error("delete_feedback: silinemedi:", error.message);
        throw new HttpError(500, GENERIC_ERROR);
    }
    if (!Array.isArray(data) || data.length !== 1) {
        throw new HttpError(404, "Öneri bulunamadı.");
    }
    return json(200, { ok: true });
}

async function deleteCompletedFeedback(caller: Caller, _body: Record<string, unknown>): Promise<Response> {
    const { data, error } = await admin().from("feedback").delete().eq("status", "tamamlandi").select("id");
    if (error) {
        console.error("delete_completed_feedback: silinemedi:", error.message);
        throw new HttpError(500, GENERIC_ERROR);
    }
    const deleted = Array.isArray(data) ? data.length : 0;
    if (caller.audit) {
        caller.audit.details.deleted_count = deleted;
    }
    return json(200, { ok: true, deleted });
}

// Denetim kaydını listeler. Salt okunur; kayda alınmaz. Yalnızca admin (authenticate zaten doğruladı).
const AUDIT_LIST_MAX = 500;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISTANBUL_OFFSET_MS = 3 * 3600 * 1000; // Europe/Istanbul sabit UTC+3 (yaz saati yok)

// "YYYY-MM-DD" → İstanbul gününün başlangıcı (ms). Geçersiz takvim günü (ör. 31 Şubat) reddedilir.
function optionalIstanbulDayStart(value: unknown): number | null {
    if (value === undefined || value === null || value === "") {
        return null;
    }
    if (typeof value !== "string" || !DATE_RE.test(value)) {
        throw new HttpError(400, "Geçersiz istek.");
    }
    const t = Date.parse(value + "T00:00:00+03:00");
    if (!Number.isFinite(t) || new Date(t + ISTANBUL_OFFSET_MS).toISOString().slice(0, 10) !== value) {
        throw new HttpError(400, "Geçersiz istek.");
    }
    return t;
}

async function listAuditLog(_caller: Caller, body: Record<string, unknown>): Promise<Response> {
    const action = optionalChoice(body.audit_action, Array.from(AUDITED_ACTIONS));
    const fromMs = optionalIstanbulDayStart(body.from_date);
    const toStartMs = optionalIstanbulDayStart(body.to_date);
    if (fromMs !== null && toStartMs !== null && fromMs > toStartMs) {
        throw new HttpError(400, "Geçersiz istek.");
    }

    let query = admin()
        .from("audit_log")
        .select("id, created_at, actor_id, action, outcome, status_code, target_user_id, target_username, details, ip, user_agent")
        .order("created_at", { ascending: false })
        .limit(AUDIT_LIST_MAX + 1);
    if (action) {
        query = query.eq("action", action);
    }
    if (fromMs !== null) {
        query = query.gte("created_at", new Date(fromMs).toISOString());
    }
    if (toStartMs !== null) {
        query = query.lt("created_at", new Date(toStartMs + 86400000).toISOString());
    }
    const { data, error } = await query;
    if (error) {
        console.error("list_audit_log: kayıtlar alınamadı:", error.message);
        throw new HttpError(500, GENERIC_ERROR);
    }
    const rows: unknown[] = Array.isArray(data) ? data : [];
    const truncated = rows.length > AUDIT_LIST_MAX;
    return json(200, { ok: true, items: truncated ? rows.slice(0, AUDIT_LIST_MAX) : rows, truncated });
}

const actions: Record<string, (caller: Caller, body: Record<string, unknown>) => Promise<Response>> = {
    reset_password: resetPassword,
    create_user: createUser,
    update_full_name: updateFullName,
    list_users: listUsers,
    set_disabled: setDisabled,
    delete_user: deleteUser,
    send_notification: sendNotification,
    get_user_data: getUserData,
    list_feedback: listFeedback,
    update_feedback: updateFeedback,
    delete_feedback: deleteFeedback,
    delete_completed_feedback: deleteCompletedFeedback,
    list_audit_log: listAuditLog,
};

Deno.serve(async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: corsHeaders });
    }
    try {
        if (req.method !== "POST") {
            throw new HttpError(405, "Geçersiz istek.");
        }
        const authed = await authenticate(req);
        let body: Record<string, unknown>;
        try {
            const parsed = await req.json();
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                throw new Error("bad body");
            }
            body = parsed as Record<string, unknown>;
        } catch {
            throw new HttpError(400, "Geçersiz istek.");
        }
        const handler = typeof body.action === "string" ? actions[body.action] : undefined;
        if (!handler || !Object.prototype.hasOwnProperty.call(actions, body.action as string)) {
            throw new HttpError(400, "Geçersiz istek.");
        }

        // Denetlenen işlemlerde bağlam hazırlanır; kayıt, sonuç belli olunca tek yerden yazılır.
        const actionName = body.action as string;
        const audit: AuditCtx | null = AUDITED_ACTIONS.has(actionName)
            ? {
                action: actionName,
                ip: clientIp(req),
                userAgent: cleanHeader(req.headers.get("user-agent"), 200),
                targetUserId: typeof body.user_id === "string" && UUID_RE.test(body.user_id) ? body.user_id.toLowerCase() : null,
                targetUsername: null,
                details: {},
                written: false,
            }
            : null;
        const caller: Caller = { id: authed.id, audit };
        let response: Response;
        try {
            response = await handler(caller, body);
        } catch (e) {
            await writeAudit(caller, "error", e instanceof HttpError ? e.status : 500);
            throw e;
        }
        await writeAudit(caller, response.status < 400 ? "ok" : "error", response.status);
        return response;
    } catch (e) {
        if (e instanceof HttpError) {
            return json(e.status, { error: e.message });
        }
        console.error("admin-users beklenmeyen hata:", e instanceof Error ? e.message : "bilinmiyor");
        return json(500, { error: GENERIC_ERROR });
    }
});
