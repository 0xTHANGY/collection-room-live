# 多人收藏房间

打开公共房间，浏览大家上传的照片和故事。每位藏友都可以分享个人房间，或用二维码邀请访客投稿。初始房间为空。

## 本地运行

在本目录执行：

```sh
python3 -m http.server 8000
```

打开 [http://localhost:8000/index.html](http://localhost:8000/index.html)。`config.js` 任意一项留空即进入「本地演示模式」。两个登录按钮都建立本地会话，邮箱方式会模拟登录，同一邮箱可找回同一浏览器中的演示身份。照片压缩后以 data URL 保存在 localStorage，每张照片的压缩目标上限为 160 KiB。用相同协议、主机和端口打开第二个标签页，上传后会自动同步。两个标签页共享登录状态，隐身窗口有独立的演示数据。二维码库经 CDN 加载，生成二维码需要联网。

## 现场五分钟接入 Supabase

1. 在 Supabase Dashboard 创建一个项目。打开 **SQL Editor**，运行 [schema.sql](./schema.sql) 全文。脚本可对同一套表结构重复执行。
2. 在项目的 **Connect** 或 **Settings → API Keys** 找到 Project URL 和公开的 publishable key（旧项目也可用 `anon` key），填入 [config.js](./config.js) 的 `SUPABASE_URL` 和 `SUPABASE_ANON_KEY`。任何访问网页的人都能读取该文件，请只填公开密钥。
3. 在 **Authentication → Sign In / Providers** 开启 **Anonymous Sign-Ins**。要演示邮件登录，也开启 **Email**，确认 Magic Link 模板使用 `{{ .ConfirmationURL }}`。Supabase 自带邮件服务只向项目组织的团队成员发信，且有很低的发送限额。面向外部访客发信需要自定义 SMTP。 [匿名登录](https://supabase.com/docs/guides/auth/auth-anonymous) · [邮件登录](https://supabase.com/docs/guides/auth/auth-email-passwordless) · [SMTP](https://supabase.com/docs/guides/auth/auth-smtp)
4. 在 **Authentication → URL Configuration** 将 **Site URL** 设为主要入口，如 `http://localhost:8000/index.html`。在 **Redirect URLs** 添加该入口和用于保留扫码目标的 `http://localhost:8000/index.html?returnTo=*`。使用其他主机、端口或子目录时按实际地址配置同样两项，线上扫码使用手机可访问的 HTTPS 地址。应用的邮件回跳保留扫码或上传路由。 [回跳地址](https://supabase.com/docs/guides/auth/redirect-urls)
5. 刷新网页，用访客方式登录并发布一张有权公开的照片；在第二个浏览器确认公共房间会自动更新。发布后照片和内容均可公开访问。匿名身份依赖会话，退出或清除浏览器数据后通常无法找回。

部署选项（本仓库仅提供说明）：可把这六个文件所在目录作为静态站点根目录交给 Surge、Netlify Drop 或 Vercel，选择纯静态站点、留空构建命令。

## 房间链接

| 地址 | 内容 |
| --- | --- |
| `index.html#/` | 所有人上传的藏品 |
| `index.html#/room/<user_id>` | 按 `user_id` 筛选，显示此房主亲自上传的藏品 |
| `index.html#/room/<room_owner_id>/contributions` | 按 `room_owner_id` 筛选，显示投到此房间的全部藏品 |
| `index.html#/share/<room_owner_id>` | 复制两种浏览链接，生成房间投稿二维码 |
| `index.html#/qr/<room_owner_id>` | 登录后向指定房间投稿，发布后打开该房间展陈 |

`user_id` 永远是上传者，`room_owner_id` 是收录藏品的房间。房间 ID 必须对应已存在的 Auth 用户，持有链接的已登录访客可以投稿。这样扫码访客可直接参与，房间无需预先配置成员或邀请名单。上传者可以通过 API 修改自己的名字和故事或删除自己的记录，房主也只能操作自己上传的记录。`collection-photos` 是公开 bucket，支持 JPG、PNG、WebP，单图最多 5 MiB。照片在浏览器压缩，最长边最多 1200 像素。

## 用第二个账号验证 RLS

以下验证针对已接入的 Supabase 项目。本地演示使用浏览器存储。

1. 浏览器 A 匿名登录，上传一件标明「示例」的藏品，记录藏品 UUID。在 A 的开发者工具网络面板中，可从对 `rest/v1/items` 的 POST 请求体读取 `id`。同时记录 A 的用户 UUID 和 `image_path`。
2. 在另一个浏览器或隐身窗口 B 打开同一项目页面。登录前可以看到 A 的藏品；登录后用 A 的扫码入口投稿。确认 B 的记录用自己的 `user_id`、A 的 `room_owner_id`，并出现在 A 的「房间展陈」。
3. 在 B 的控制台运行下面的代码，把 `<A 的藏品 UUID>` 改为第 1 步获取的值。B 的 Supabase 请求应返回错误或零行。刷新 A 的房间确认名字未改变。可以用 B 自己的藏品 UUID 重试，预期返回一行。

```js
const { SUPABASE_URL, SUPABASE_ANON_KEY } = await import('./config.js');
const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');
const db = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const aItem = '<A 的藏品 UUID>';
const { data, error } = await db.from('items')
  .update({ name: '示例：RLS 测试' })
  .eq('id', aItem)
  .select('id');
console.log({ data, error });
```

4. 可以在 B 用同样的 `.eq('id', aItem).select('id')` 测试 `.delete()`，预期零行或错误。B 若尝试用 A 的用户 UUID 作为 `user_id` 插入记录，或把照片上传到 A 的对象前缀，应被拒绝。请使用浏览器会话执行上述测试，SQL Editor 的管理员角色会绕过 RLS。

## 骨架范围

- 应用界面支持上传和浏览。编辑、删除通过 Supabase API 测试。
- 发图和写入记录是两个请求。同一页面保留未完成的投稿和 ID 以便重试；中途关闭页面或修改草稿，已上传的照片可能需要管理员清理。通过 API 删除记录时也需要另行清理照片。
- 原图支持浏览器可解码的 JPG、PNG 和 WebP。手机上的 HEIC 可先转为 JPG。
- 若要跨设备体验投稿，各设备需要能访问同一个站点和 Supabase 项目。本地演示模式的照片只在当前浏览器数据区内共享。
