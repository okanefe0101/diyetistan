// Supabase Edge Function: food-chat
// Asistan ekranının Gemini çağrısı. Giriş yapmış herhangi bir kullanıcı çağırabilir (admin şartı yok).
// service_role anahtarı yalnızca ortam değişkeninden okunur (Supabase bunu otomatik tanımlar).
// Gemini anahtarı yalnızca GEMINI_API_KEY ortam değişkeninden okunur; koda/depoya yazılmaz.
//
// İstek: { message: "<kullanıcının yazdığı metin>" }
// Yanıt: { ok: true, meal: "sabah"|"ogle"|"aksam"|"ara_ogun"|null,
//          items: [{ name, quantity, measure, estimated_grams }, ...] }
//
// Bu fonksiyon ürün eşleştirmesi YAPMAZ (tarayıcıda yerel arama ile yapılır) ve hiçbir
// Supabase tablosuna yazmaz/okumaz; tek işi mesajı Gemini'ye gönderip yapılandırılmış,
// doğrulanmış bir JSON döndürmektir. Kaydı yalnızca kullanıcı "Onayla" deyince istemci,
// mevcut yemek ekleme fonksiyonuyla yazar.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const ALLOWED_ORIGIN = Deno.env.get("ALLOWED_ORIGIN") ?? "*";
const GEMINI_MODEL = "gemini-3.5-flash-lite";

const corsHeaders: Record<string, string> = {
    "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
};

const GENERIC_ERROR = "Şimdi kullanılamıyor. Daha sonra tekrar dene ya da elle ekle.";
const MESSAGE_MAX = 300;
const MEASURES = ["yemek_kasigi", "tatli_kasigi", "cay_kasigi", "bardak", "cay_bardagi", "dilim", "avuc", "porsiyon", "adet"] as const;
const MEALS = ["sabah", "ogle", "aksam", "ara_ogun"] as const;
const MAX_ITEMS = 10;
const MAX_GRAMS = 5000;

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

// service_role istemcisi: yalnızca JWT doğrulamak için kullanılır, hiçbir tabloya erişmez.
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

// JWT'yi Supabase Auth'a doğrulatır (imza + süre + oturum). admin-users'tan farkı: rol
// kontrolü yok, yalnızca geçerli bir oturum yeterli (Asistan tüm kullanıcılarda açık).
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
    return { id: data.user.id };
}

// Kullanıcı mesajı: boş olamaz, kontrol karakteri içeremez, en fazla MESSAGE_MAX karakter.
function requireMessage(value: unknown): string {
    const n = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
    if (!n) {
        throw new HttpError(400, "Mesaj boş olamaz.");
    }
    if ([...n].length > MESSAGE_MAX) {
        throw new HttpError(400, "Mesaj en fazla " + MESSAGE_MAX + " karakter olabilir.");
    }
    // deno-lint-ignore no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(n)) {
        throw new HttpError(400, "Mesaj geçersiz karakter içeriyor.");
    }
    return n;
}

// Gemini'den istenen yapılandırılmış çıktının şeması (OpenAPI alt kümesi, Gemini'nin beklediği biçim).
const RESPONSE_SCHEMA = {
    type: "OBJECT",
    properties: {
        meal: { type: "STRING", enum: [...MEALS, "belirsiz"] },
        items: {
            type: "ARRAY",
            items: {
                type: "OBJECT",
                properties: {
                    name: { type: "STRING" },
                    quantity: { type: "NUMBER" },
                    measure: { type: "STRING", enum: [...MEASURES, "belirsiz"] },
                    estimated_grams: { type: "NUMBER" },
                },
                required: ["name", "estimated_grams"],
            },
        },
    },
    required: ["meal", "items"],
};

function buildPrompt(message: string): string {
    return (
        "Sen bir diyet takip uygulamasının yemek kaydı asistanısın. Kullanıcının Türkçe mesajından " +
        "ne yediğini çıkar. Yalnızca verilen şemaya uyan JSON üret, başka hiçbir metin ekleme.\n\n" +
        'Öğün alanı ("meal"): mesajda sabah/kahvaltı, öğle/öğlen, akşam ya da ara öğün/atıştırmalık gibi bir ' +
        'ifade varsa sırasıyla "sabah", "ogle", "aksam", "ara_ogun" döndür. Mesajda hiçbir öğün ipucu yoksa ' +
        '"belirsiz" döndür; tahmin etme.\n\n' +
        '"items" dizisindeki her öğe için:\n' +
        '- "name": yemeğin/ürünün adı, sade ve kısa (ör. "makarna", "beyaz peynir").\n' +
        '- "quantity": kullanıcının belirttiği sayı (ör. "5 kaşık" için 5). Belirtilmemişse alanı boş bırak.\n' +
        '- "measure": yalnızca şu listeden biri olabilir: ' +
        MEASURES.join(", ") +
        '. Bunlardan hiçbiri uymuyorsa (ör. "yarım paket", "bir tutam") "belirsiz" döndür.\n' +
        '- "estimated_grams": bu öğenin TOPLAM tahmini gramı (sayı). measure "belirsiz" ise bu alanı sen ' +
        "makul şekilde tahmin et; measure listedeki bir değerse de yine bir tahmin ver (istemci tarafında " +
        "yerel ölçü tablosuyla yeniden hesaplanacak, ama bu alan boş kalamaz).\n\n" +
        "Mesajda hiç yemek/yiyecek geçmiyorsa items dizisini boş bırak. Yorum, açıklama veya başka alan ekleme.\n\n" +
        'Kullanıcı mesajı: "' + message + '"'
    );
}

type GeminiItem = { name: string; quantity: number | null; measure: string | null; estimated_grams: number };
type GeminiResult = { meal: string | null; items: GeminiItem[] };

async function callGemini(message: string): Promise<GeminiResult> {
    const apiKey = Deno.env.get("GEMINI_API_KEY");
    if (!apiKey) {
        console.error("GEMINI_API_KEY tanımlı değil.");
        throw new HttpError(500, GENERIC_ERROR);
    }
    const url = "https://generativelanguage.googleapis.com/v1beta/models/" + GEMINI_MODEL + ":generateContent";
    let res: Response;
    try {
        res = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
            body: JSON.stringify({
                contents: [{ role: "user", parts: [{ text: buildPrompt(message) }] }],
                generationConfig: {
                    responseMimeType: "application/json",
                    responseSchema: RESPONSE_SCHEMA,
                    thinkingConfig: { thinkingLevel: "MINIMAL" },
                },
            }),
        });
    } catch (e) {
        console.error("Gemini isteği başarısız:", e instanceof Error ? e.message : "bilinmiyor");
        throw new HttpError(502, GENERIC_ERROR);
    }
    if (res.status === 429) {
        console.error("Gemini kota/sınır hatası (429).");
        throw new HttpError(429, GENERIC_ERROR);
    }
    if (!res.ok) {
        console.error("Gemini hata döndürdü:", res.status, await res.text().catch(() => ""));
        throw new HttpError(502, GENERIC_ERROR);
    }
    // deno-lint-ignore no-explicit-any
    let payload: any;
    try {
        payload = await res.json();
    } catch {
        throw new HttpError(502, GENERIC_ERROR);
    }
    const text = payload?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (typeof text !== "string") {
        console.error("Gemini yanıtında metin yok.");
        throw new HttpError(502, GENERIC_ERROR);
    }
    try {
        return JSON.parse(text);
    } catch {
        console.error("Gemini yanıtı JSON olarak ayrıştırılamadı.");
        throw new HttpError(502, GENERIC_ERROR);
    }
}

// Gemini'den gelen veri hiçbir şekilde doğrudan kullanılmaz; her alan burada yeniden doğrulanır.
function validateResult(raw: unknown): GeminiResult {
    if (!raw || typeof raw !== "object") {
        throw new HttpError(502, GENERIC_ERROR);
    }
    const r = raw as Record<string, unknown>;
    const mealRaw = typeof r.meal === "string" ? r.meal : "belirsiz";
    const meal = (MEALS as readonly string[]).includes(mealRaw) ? mealRaw : null;

    const itemsRaw = Array.isArray(r.items) ? r.items : [];
    if (itemsRaw.length > MAX_ITEMS) {
        throw new HttpError(502, GENERIC_ERROR);
    }
    const items: GeminiItem[] = itemsRaw.map((it) => {
        if (!it || typeof it !== "object") {
            throw new HttpError(502, GENERIC_ERROR);
        }
        const o = it as Record<string, unknown>;
        const name = typeof o.name === "string" ? o.name.replace(/\s+/g, " ").trim().slice(0, 100) : "";
        if (!name) {
            throw new HttpError(502, GENERIC_ERROR);
        }
        const quantity =
            typeof o.quantity === "number" && isFinite(o.quantity) && o.quantity > 0 && o.quantity <= 1000
                ? o.quantity
                : null;
        const measureRaw = typeof o.measure === "string" ? o.measure : "belirsiz";
        const measure = (MEASURES as readonly string[]).includes(measureRaw) ? measureRaw : null;
        const grams = typeof o.estimated_grams === "number" ? Math.round(o.estimated_grams) : NaN;
        if (!isFinite(grams) || grams < 1 || grams > MAX_GRAMS) {
            throw new HttpError(502, GENERIC_ERROR);
        }
        return { name, quantity, measure, estimated_grams: grams };
    });

    return { meal, items };
}

Deno.serve(async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: corsHeaders });
    }
    try {
        if (req.method !== "POST") {
            throw new HttpError(405, "Geçersiz istek.");
        }
        await authenticate(req);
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
        const message = requireMessage(body.message);
        const geminiResult = await callGemini(message);
        const result = validateResult(geminiResult);
        return json(200, { ok: true, meal: result.meal, items: result.items });
    } catch (e) {
        if (e instanceof HttpError) {
            return json(e.status, { error: e.message });
        }
        console.error("food-chat beklenmeyen hata:", e instanceof Error ? e.message : "bilinmiyor");
        return json(500, { error: GENERIC_ERROR });
    }
});
