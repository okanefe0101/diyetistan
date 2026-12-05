// Supabase Edge Function: admin-users
// Yönetim sayfasının kullanıcı işlemleri. Yalnızca admin rolündeki kullanıcı çağırabilir.
// service_role anahtarı yalnızca ortam değişkeninden okunur (Supabase bunu otomatik tanımlar).
// İstek: POST { action: "reset_password", user_id: "<uuid>", password?: "<yeni şifre>" }
// password verilmezse rastgele şifre üretilir ve yanıtta bir kez döner.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const ALLOWED_ORIGIN = Deno.env.get("ALLOWED_ORIGIN") ?? "*";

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

type Caller = { id: string };

// JWT'yi Supabase Auth'a doğrulatır (imza + süre + oturum). Rol, sunucudaki güncel
// kullanıcı kaydından (app_metadata) okunur; istemciden gelen hiçbir şeye güvenilmez.
async function authenticate(req: Request): Promise<Caller> {
    const header = req.headers.get("Authorization") ?? "";
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match) {
        throw new HttpError(401, "Oturum doğrulanamadı. Yeniden giriş yap.");
    }
    const { data, error } = await admin().auth.getUser(match[1]);
    if (error || !data?.user) {
        throw new HttpError(401, "Oturum doğrulanamadı. Yeniden giriş yap.");
    }
    if (data.user.app_metadata?.role !== "admin") {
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
    const { error: updateError } = await admin().auth.admin.updateUserById(userId, { password });
    if (updateError) {
        // Şifre loglanmaz; yalnızca hata mesajı.
        console.error("reset_password: şifre güncellenemedi:", updateError.message);
        throw new HttpError(500, GENERIC_ERROR);
    }
    // Admin kendi yazdığı şifreyi zaten biliyor; yanıtta yalnızca üretilmişse döner.
    return json(200, generated ? { ok: true, password } : { ok: true });
}

const actions: Record<string, (caller: Caller, body: Record<string, unknown>) => Promise<Response>> = {
    reset_password: resetPassword,
};

Deno.serve(async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: corsHeaders });
    }
    try {
        if (req.method !== "POST") {
            throw new HttpError(405, "Geçersiz istek.");
        }
        const caller = await authenticate(req);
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
        return await handler(caller, body);
    } catch (e) {
        if (e instanceof HttpError) {
            return json(e.status, { error: e.message });
        }
        console.error("admin-users beklenmeyen hata:", e instanceof Error ? e.message : "bilinmiyor");
        return json(500, { error: GENERIC_ERROR });
    }
});
