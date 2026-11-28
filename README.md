# Hibu Hanzi · 学汉字 · Học Hán Tự & Chiết Tự

Ứng dụng web học chữ Hán thụ động dành riêng cho người Việt, khai thác tối đa lợi thế **Âm Hán Việt**, **Bộ thủ** và **Chiết tự** (mẹo nhớ và nguồn gốc chữ). 

Xem chi tiết thiết kế sản phẩm tại [DESIGN.md](DESIGN.md).

---

## 🚀 Chạy trên môi trường phát triển (Local)

```bash
# FE và BE là hai repo độc lập, mỗi repo tự cài đặt riêng
cd FE

# 1. Cài đặt các phụ thuộc
npm install

# 2. Khởi động Web Dev Server
npm run dev
# Mở trình duyệt tại: http://localhost:5173

# 3. Kiểm tra kiểu TypeScript & Build
npm run build
```

---

## ☁️ Triển khai lên Cloudflare Pages

Dự án được tối ưu 100% để chạy tĩnh (Static SPA) trên **Cloudflare Pages** mà không cần cấu hình server PostgreSQL phức tạp:

1. Đẩy mã nguồn lên kho Git (GitHub / GitLab).
2. Trên dashboard **Cloudflare Pages**, tạo project mới trỏ vào repository.
3. Thiết lập thông số Build:
   - **Framework preset**: `Vite` (hoặc `None`)
   - **Build command**: `npm run build`
   - **Build output directory**: `dist`
   - **Root directory**: để trống nếu FE là repo riêng (`FE` nếu vẫn chung repo)
4. File [FE/public/_redirects](FE/public/_redirects) đã được cấu hình sẵn để hỗ trợ routing SPA mượt mà trên Cloudflare.

---

## ✨ Các tính năng nổi bật (v0.1)

- **Thẻ Widget học thụ động**:
  - Chữ Hán to rõ, hỗ trợ chuyển đổi font: **Thư pháp** (`Ma Shan Zheng`), **Khải thư** (`Noto Serif SC`), hoặc Không chân.
  - **Âm Hán Việt viết hoa nổi bật**: Giúp nhận biết ngay nghĩa quen thuộc trong vốn từ tiếng Việt (好 = HẢO, 明 = MINH, 银行 = NGÂN HÀNG, 问题 = VẤN ĐỀ...).
  - **Pinyin** kèm dấu thanh điệu chuẩn.
  - **Phát âm Audio**: Đọc chuẩn tiếng Trung qua Web Speech Synthesis (`zh-CN`).
- **Nét viết bút thuận (Hanzi Writer)**:
  - Xem animation thứ tự từng nét viết chuẩn trên ô kẻ mễ tự/điền tự.
  - Tùy chỉnh tốc độ (0.75x, 1x, 1.5x) và làm nổi bật bộ thủ.
  - **Chế độ tập viết (Quiz/Practice canvas)**: Tự tay vẽ nét chữ với phản hồi thị giác tức thì.
- **Chiết tự & Bộ thủ chuyên sâu**:
  - Bộ thủ chủ quản kèm tên gọi tiếng Việt và ý nghĩa.
  - Chiết tự mẹo nhớ dân gian và nguồn gốc hình thành chữ Hán.
  - Phân tích từng thành phần cấu tạo (bấm vào thành phần để tra cứu tiếp).
  - Danh sách từ ghép thông dụng (bấm vào chữ trong từ ghép để xem chi tiết chữ đó).
- **Chu kỳ tự chuyển chữ (Auto-cycle Timer)**:
  - Chọn chu kỳ: 15s, 30s, 1 phút, 5 phút, hoặc Tắt (chuyển thủ công).
  - Thanh đếm ngược và nút tạm dừng/tiếp tục.
- **Tra cứu nhanh (Search)**: Tra theo chữ Hán, Pinyin, âm Hán Việt hoặc nghĩa tiếng Việt (`Ctrl+K`).
- **Sổ tay chữ đã lưu (Favorites)**: Đánh dấu sao các chữ cần ôn tập, lưu cục bộ trên trình duyệt.
- **Giao diện hiện đại**: Hỗ trợ chế độ Sáng (Giấy dó truyền thống / Rice paper) và Tối (Đá phiến obsidian), hiệu ứng chuyển động mượt mà.

### ⌨️ Phím tắt tiện ích
| Phím | Tác vụ |
|---|---|
| `Space` | Chọn chữ ngẫu nhiên khác |
| `→` / `←` | Chữ kế tiếp / Chữ trước đó |
| `W` | Mở màn hình tập nét viết |
| `D` | Mở màn hình chiết tự & bộ thủ |
| `F` | Bật/tắt lưu chữ vào sổ tay |
| `Ctrl+K` | Mở hộp thoại tìm kiếm |
| `Esc` | Đóng các hộp thoại đang mở |

---

## 📁 Cấu trúc Monorepo

```
Hibu_Hanzi/
├─ FE/                 # Repo frontend: React + Vite, Widget, HanziWriter, dữ liệu offline (src/core/)
├─ BE/                 # Repo backend: Node + Hono + Postgres (Supabase), SQL trong BE/db/
├─ data-tools/          # Công cụ xử lý & kiểm thử dữ liệu
└─ DESIGN.md            # Tài liệu thiết kế kỹ thuật và lộ trình sản phẩm
```

---

## ☁️ Triển khai BE lên Cloudflare Workers

BE có hai điểm chạy dùng chung một bộ route (`src/app.ts`):

| Lệnh | Chạy | Dùng khi |
|---|---|---|
| `npm run dev` | Node (`src/index.ts`) | Phát triển hằng ngày |
| `npm run dev:worker` | Workers runtime (`src/worker.ts`) | Thử đúng môi trường production |
| `npm run deploy` | Đẩy `src/worker.ts` lên Cloudflare | Phát hành |

### Lần đầu

```bash
cd BE
npx wrangler login

# 1. Hyperdrive giữ kết nối tới Supabase. Dùng chuỗi "Session pooler" (cổng 5432) của Supabase,
#    BỎ phần ?sslmode=no-verify ở cuối.
npx wrangler hyperdrive create hibu-db \
  --connection-string="postgresql://postgres.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres"
#    Dán id nó in ra vào wrangler.toml, thay cho PASTE_HYPERDRIVE_ID_HERE.

# 2. Mã cho trang /admin trên production (nên khác mã dùng ở máy local).
npx wrangler secret put ADMIN_TOKEN

# 3. Deploy. Lệnh in ra địa chỉ dạng https://hibu-api.<tên-tài-khoản>.workers.dev
npm run deploy
```

Sau đó, trong Cloudflare Pages của FE: **Settings → Environment variables**, đặt
`VITE_API_URL` = địa chỉ Worker ở trên, rồi build lại FE.

### Những lần sau

```bash
npm run deploy
```

### Đã có sẵn trong Worker

- **Rate limit** 120 request/phút mỗi IP (`[[ratelimits]]` trong `wrangler.toml`). `/admin` không bị tính.
- **Ping Supabase hằng ngày** lúc 03:00 UTC (`[triggers] crons`) để project Free không tự tạm dừng.
- **Log**: Cloudflare dashboard → Workers → hibu-api → Logs.

### Chạy thử Worker trên máy

```bash
# Hyperdrive khi chạy local nối thẳng tới DB bằng chuỗi này:
export CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE="$(grep ^DATABASE_URL .env | cut -d= -f2-)"
echo "ADMIN_TOKEN=$(grep ^ADMIN_TOKEN .env | cut -d= -f2)" > .dev.vars
npm run dev:worker          # http://localhost:8787
```

---

## 🔄 Đồng bộ giữa các thiết bị ("mã đồng bộ")

Không cần tài khoản: FE sinh một **mã bí mật** (128 bit) trên máy người dùng, mã hoá dữ liệu học bằng AES-GCM
ngay trong trình duyệt, rồi chỉ gửi lên một chuỗi đã mã hoá. Khoá tra cứu trên máy chủ là SHA-256 của mã, nên
máy chủ không đọc được dữ liệu và không biết mã. Code: `src/sync.ts`, `src/limits.ts`; FE: `src/learn/sync*.ts`.

### API (`/sync/:id`, `:id` = 64 ký tự hex thường)

| Method | Mô tả | Kết quả |
|---|---|---|
| `GET /sync/:id` | Lấy bản hiện tại | `200 {version, data, updatedAt}` hoặc `404` |
| `PUT /sync/:id` | Body `{base, data}`. `base=0` tạo mới; `base>0` ghi đè nếu `version == base` | `200 {version, updatedAt}`; `409 {version, data, updatedAt}` khi bị người khác ghi trước; `404` nếu `base>0` mà bản ghi đã bị xoá; `400` / `413` khi sai định dạng / quá lớn (1,5 MB) |
| `DELETE /sync/:id` | Tắt đồng bộ + xoá dữ liệu trên máy chủ | `204` (idempotent) |

Mọi phản hồi `/sync` có `Cache-Control: no-store`.

### Phát hành (làm theo thứ tự: BE trước, FE sau)

1. **Chạy migration trên Supabase** (SQL Editor, dán nội dung `BE/db/19-sync.sql` rồi Run). File chạy lại nhiều lần
   được (`IF NOT EXISTS`). Docker dev (`npm run db:reset`) tự chạy file này khi tạo DB mới.
2. **Rate limit (tuỳ chọn nhưng nên có)**: `wrangler.toml` đã khai báo thêm hai binding `SYNC_RATE_LIMITER`
   (30 request/phút/IP cho `/sync`) và `SYNC_CREATE_LIMITER` (5 lần tạo mã mới/phút/IP; Cloudflare chỉ hỗ trợ chu kỳ
   10 hoặc 60 giây). Thiếu binding thì code bỏ qua giới hạn đó (riêng `/sync` quay về `RATE_LIMITER` chung 120/phút).
   `namespace_id` 1002 và 1003 phải chưa dùng trong tài khoản Cloudflare.
3. `npm run deploy` (Worker). Cron hằng ngày 03:00 UTC ngoài ping Supabase còn xoá các bản đồng bộ không cập nhật
   quá 400 ngày.
4. Sau đó mới build/deploy FE (Cloudflare Pages). FE cũ chưa gọi `/sync` nên không bị ảnh hưởng; ngược lại FE mới
   gặp BE cũ (chưa có bảng) sẽ báo "Máy chủ đang gặp sự cố" và vẫn dùng bình thường.
5. Trên Supabase nên giữ RLS bật cho `sync_blobs` (migration đã bật) để khoá API công khai (anon key) khỏi bảng này;
   Worker nối bằng role `postgres` nên không bị ảnh hưởng.

### Test

```bash
npm run typecheck
npm test                                   # unit test, bỏ qua test cần DB
docker run -d --name hibu-test-pg -e POSTGRES_USER=hibu -e POSTGRES_PASSWORD=hibu -e POSTGRES_DB=hibu -p 127.0.0.1:5435:5432 postgres:17
TEST_DATABASE_URL=postgresql://hibu:hibu@127.0.0.1:5435/hibu npm test
```

Test tích hợp chỉ chạy khi có `TEST_DATABASE_URL` và **từ chối chạy nếu host không phải localhost/127.0.0.1**
(test tạo/xoá dòng và chạy `db/19-sync.sql`). Không bao giờ trỏ nó vào Supabase thật.
