# admin-users Edge Function – yayınlama (Adım A)

Gizli değişken eklemen GEREKMEZ: `SUPABASE_URL` ve `SUPABASE_SERVICE_ROLE_KEY`
Supabase tarafından fonksiyona otomatik verilir. Anahtarı hiçbir yere yazma.

## Yol 1: Supabase paneli
1. Supabase paneli → **Edge Functions** → **Deploy a new function** → **Via Editor**.
2. Fonksiyon adı: `admin-users` (birebir bu ad; arayüz bu adı çağırır).
3. Editördeki hazır kodu sil, `index.ts` dosyasının tamamını yapıştır → **Deploy**.
4. Fonksiyonun **Details/Settings** bölümünde **Verify JWT** seçeneğini KAPAT.
   (Fonksiyon JWT'yi ve admin rolünü kendisi doğrular; her çağrıda 401/403 döner.)

## Yol 2: CLI
```
supabase login
supabase functions deploy admin-users --no-verify-jwt --project-ref pelhknwhiuxkrhrvnunr
```
(Komutu bu klasör yapısının kökünde, yani `supabase/functions/admin-users/index.ts`
dosyasının bulunduğu proje kökünde çalıştır.)

## Hızlı kontrol (şifre alanı boş gönderilirse fonksiyon rastgele şifre üretir; arayüz şifreyi admin yazar)
Admin olarak girip tarayıcı konsolunda:
```
DiyetistanSupabase.client.functions.invoke("admin-users", { body: { action: "x" } })
```
`400` ("Geçersiz istek") dönmesi, fonksiyonun yayında ve admin doğrulamasının çalıştığı anlamına gelir.
Normal kullanıcıyla aynı çağrı `403` dönmelidir.
