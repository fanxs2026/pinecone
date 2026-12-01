# Pinecone 企业 SSO（单点登录）对接指南

> 版本：v1.0.0 · 配套实施：SSO/OIDC（Phase 1）+ SAML 2.0 + SCIM 2.0
> 适用：Pinecone 部署方 与**企业客户 IT 管理员**协作完成对接
> 本版更新：新增 **SAML 2.0** 支持（SP 发起 + ACS 断言验证 + SP 元数据导出 + JIT）；新增 **SCIM 2.0 用户与组预配**（Bearer 鉴权 + 组→角色 RBAC 映射 + 管理 UI）

---

## 〇、双协议总览

| 协议 | 状态 | 适用身份源 |
|---|---|---|
| **OIDC** | ✅ 已支持 | Entra ID、企业微信（经网关）、Authing、Okta、Keycloak、Ping（OIDC 端点） |
| **SAML 2.0** | ✅ 已支持 | ADFS、Entra ID、Okta、Ping Identity（SAML 应用）等 SAML IdP |
| **SCIM 2.0 预配** | ✅ 已支持 | Entra / Okta 等 IdP 自动同步用户与组（组名→角色 = RBAC） |
| LDAP/AD 直连 | ❌ 未实现（提需求见 §六） | 老式 LDAP 目录 |

两者**登录标识一致（邮箱）**、**用户管理一致（JIT 自动建号 + 域名白名单）**；Pinecone 侧配置均在「设置 → 企业登录（OIDC · SAML）」。

---

## 一、能力概览

| 项 | 值 |
|---|---|
| 协议 | **OIDC**（Authorization Code + PKCE S256）· **SAML 2.0**（SP 发起 + HTTP-POST 断言消费） |
| 预配 | **SCIM 2.0**：用户/组自动同步 + 组名→角色映射（RBAC 落地） |
| 身份源 | 任何标准 OIDC Provider / 任何标准 SAML IdP |
| 登录标识 | 用户 **邮箱**（OIDC: `email` claim；SAML: `email` 属性或 NameID） |
| 用户管理 | 邮箱匹配已有账号；不存在则**自动创建**并加入工作区（MEMBER 角色）——JIT Provisioning |
| 域名白名单 | 可选：仅允许指定邮箱域名登录（如 `@company.com`） |
| 安全 | OIDC: clientSecret AES-256-GCM 加密存储 + state/nonce/PKCE；SAML: IdP 证书签名验证 + 时间窗校验 + RelayState 防 CSRF；SCIM: Bearer Token（sha256 哈希存储） |
| 当前不支持 | LDAP/AD 直连（见 §六 提需求方式） |

**登录流程（OIDC）**：
```
用户点击登录页「使用 SSO 登录」
  → 后端 /api/auth/sso/:id/authorize（发现 issuer + PKCE + state/nonce）
  → 浏览器跳转企业 IdP 登录页
  → 企业用户完成认证
  → IdP 302 回 /api/auth/sso/:id/callback
  → 后端换 token → userinfo 取邮箱 → 白名单校验 → 建/匹配用户 → 发 httpOnly cookie
  → 跳转 Pinecone 首页（已登录）
```

**登录流程（SAML 2.0）**：见 §八 8.1。

---

## 二、对接前需要向企业客户收集的信息

| # | 信息 | 示例 | 来源 |
|---|------|------|------|
| 1 | **Issuer URL**（OIDC 发行方） | `https://login.microsoftonline.com/contoso.onmicrosoft.com/v2.0` | IdP 应用注册页 |
| 2 | **Client ID**（应用 ID） | `8f1c2a9e-...` | IdP 应用注册页 |
| 3 | **Client Secret**（客户端密钥） | `vzr8Q~...` | IdP 应用注册页（仅显示一次） |
| 4 | **允许登录的邮箱域名**（可选） | `company.com` | 企业 IT 提供 |
| 5 | **回调（Redirect URI）白名单** | 见下方 | 由您告知企业 |

**需要提供给企业客户在 IdP 侧登记的**：
- **回调 URI（Redirect URI）**：`https://<您的后端域名>/api/auth/sso/<providerId>/callback`
  > providerId 在 Pinecone 中创建 SSO 配置后生成（uuid）；也可先登记通配或域名根路径，创建后回填
- **登出/前后端地址**（非必需）：`https://<前端域名>/`

---

## 三、Pinecone 侧配置步骤

> 配置入口：设置页 → **企业登录** 页签（仅工作区管理员可见）。创建身份源时用**下划线页签切换协议类型**（OIDC / SAML）。

### 3.1 OIDC 类型配置

1. 设置 → 企业登录 → 新建身份源 → 保持 **OIDC** 页签；
2. 填写表单：

| 字段 | 说明 |
|---|---|
| 名称 | 显示名（如「Contoso 企业 SSO」） |
| Issuer | OIDC 发行方 URL（自动发现 `.well-known/openid-configuration`） |
| Client ID | IdP 应用客户端 ID |
| Client Secret | IdP 应用机密（**仅创建时显示一次**，AES 密文落库） |
| Scopes | 默认 `openid profile email` |
| 域名白名单 | 可选：`company.com`（多个逗号分隔） |

3. 创建后把回调地址 `https://<Pinecone域名>/api/auth/sso/{providerId}/callback` 登记到 IdP 应用。

### 3.2 SAML 类型配置

1. 设置 → 企业登录 → 新建身份源 → 切到 **SAML** 页签；
2. 填写表单：

| 字段 | 说明 |
|---|---|
| 名称 | 显示名（如「ADFS 企业账号」） |
| SP Entity ID | 本系统 SP 标识（默认 `urn:pinecone:saml:sp`） |
| IdP 元数据 XML | 从 IdP 导出的元数据（含 SingleSignOnService 地址与签名证书） |
| 域名白名单 | 可选：`company.com` |

3. 创建后界面显示 **ACS 消费地址**（`https://<域名>/api/auth/saml/<id>/acs`）与 **SP 元数据导出地址**，填入 IdP 侧 SP 应用；详细见 §八。

### 3.3 验证配置

```
# 1) 查询列表（确认创建成功）
GET /api/workspaces/{wsId}/sso-providers
→ [{ "id": "...", "name": "Contoso 企业 SSO", "providerType": "OIDC" }]

# 2) 登录页可用性（公开接口）
GET /api/auth/sso/providers?workspaceId={wsId}

# 3) 发起授权（浏览器直接访问，OIDC 应 302 到企业 IdP 登录页）
GET /api/auth/sso/{providerId}/authorize
#    SAML 应返回含 SAMLRequest 的 IdP 登录 URL
GET /api/auth/saml/{providerId}/login
#    SAML SP 元数据（IdP 可一键导入）
GET /api/auth/saml/{providerId}/metadata
```

### 3.4 常见失败排查

| 现象 | 原因 | 处理 |
|---|---|---|
| authorize 返回 400「issuer discovery failed」 | issuer URL 填错/不支持 OIDC/后端网络不通 | 用浏览器/curl 访问 `{issuer}/.well-known/openid-configuration` 应返回 JSON |
| 回调后跳 `/login?sso=token_exchange_failed` | clientId/Secret 不匹配、回调 URI 未登记 | 核对 IdP 应用配置三项 |
| 跳 `/login?sso=domain not allowed: xxx` | 邮箱域名不在白名单 | 检查 `domainWhitelist` |
| 跳 `/login?sso=no_email_in_claims` | IdP 未返回 email claim | 在 IdP 确认「email」权限已授权（Entra 需 grant openid+profile+email） |
| 用户登录后不在目标工作区 | 见 §四 说明 | 工作区权限按需调整 |
| SAML ACS 报 `saml_assertion_invalid` | 签名校验失败/证书轮换未更新 | 核对 IdP 元数据为最新（见 §十） |

---

## 四、账号与权限模型（对接时需告知企业）

1. **邮箱即身份**：SSO 登录用 `email` claim 匹配用户。企业邮箱必须是 Pinecone 中用户的唯一标识。
2. **自动建号 + 自动入工作区**：首次登录自动创建用户（无密码，不能用密码登录，符合最小面），并自动加入该 SSO 配置所属工作区（角色 MEMBER）。
3. **白名单是安全边界**：强烈建议企业客户配置 `domainWhitelist`，防止外部域名账号误入。白名单匹配时已做 **trim + 小写归一化**（`Company.com` 与 `company.com` 等价），配置时无需关心大小写与首尾空格。
4. **密码账号互不影响**：同一邮箱若已有密码账号，SSO 登录会复用该账号（邮箱唯一）；SSO 用户被禁用（`active=false`）后无法登录。
5. **生产部署建议**：设置环境变量 `SSO_REDIRECT_BASE_URL=https://<后端域名>`（回调基地址），避免依赖请求头推导。

---

## 五、主流 IdP 配置速查

### 5.1 Microsoft Entra ID（Azure AD）
1. 应用注册 → 新建「Web」平台应用
2. 记录：`Directory (tenant) ID`（拼进 issuer）、`Application (client) ID`、`Client secret`
3. Issuer：`https://login.microsoftonline.com/{tenant-id}/v2.0`
4. Redirect URI：登记 Pinecone 回调地址
5. API 权限：`openid` `profile` `email`（Microsoft Graph 或 Entra ID token 的 email 需管理员同意）

### 5.2 企业微信（企业互联 / 自建应用）
> 企业微信原生提供的是「企业微信登录」OAuth2；若对接的是支持 OIDC 的企业网关/Authing 等中间层，用中间层的 issuer 即可。企业微信自建应用本身不暴露标准 OIDC discovery，**建议经 Authing/飞书身份源 等 OIDC 网关接入**。

### 5.3 Authing / Okta / Keycloak（标准 OIDC）
- Authing：Issuer = `https://{app}.authing.cn/oidc`（应用详情 → 端点信息）
- Okta：Issuer = `https://{org}.okta.com/oauth2/default`
- Keycloak：Issuer = `https://{host}/realms/{realm}`
- 均支持标准 discovery；Redirect URI 登记 Pinecone 回调即可

---

## 六、需要支持其他类型 SSO 时，如何提需求

**当前已支持：OIDC（`providerType="OIDC"`）与 SAML 2.0（`providerType="SAML"`）**。若客户要求其他协议，按下面模板提出需求即可——架构已预留 `providerType` 扩展位：

> **需求模板（发给 Pinecone 实施方）**
> ```
> 【客户】xxx 公司（行业/规模）
> 【要求】SSO 协议：□ LDAP/AD 直连  □ 企业微信原生  □ 钉钉原生  □ 其他：___
> 【客户 IdP 环境】IdP 产品名 + 版本（如 ADFS 3.0 / 深信服 / 飞连）
> 【已有材料】□ 已注册应用  □ LDAP 地址/端口：___
> 【期望】□ 只要能登录  □ 需要自动建号入工作区  □ 需要组映射（AD 组→Pinecone 角色）
> 【对接窗口】___；【我方对接人/测试账号】___
> ```

**评估参考（各方案工作量与前置条件）**：
| 类型 | 工作量 | 前置条件 |
|---|---|---|
| LDAP/AD 直连 | M | 客户提供 AD 服务器地址/端口/绑定账号；需网络可达；用户名→邮箱映射规则 |
| 企业微信/钉钉原生 | M | 各自开放平台应用凭证；扫码/授权回调域名备案 |
| 多协议统一（SAML+OIDC+LDAP 混合） | L | 建议引入身份网关（如 Keycloak/Authing）统一接入，Pinecone 只对接一个 OIDC |

**提需求渠道**：直接在对话中说明「客户要求 XX 协议 SSO + 上方模板信息」，实施方将按 `SsoProvider.providerType` 扩展对应适配器，不影响现有 OIDC/SAML 配置与数据。

---

## 七、安全说明（交付方备忘）

- PKCE S256：授权码换 token 绑定 code_verifier，防授权码拦截
- `state` + `nonce`：防 CSRF 与 id_token 重放；state 内存存储 5 分钟过期
- clientSecret：AES-256-GCM 加密落库（密钥派生自 JWT_ACCESS_SECRET）
- 回调端点 `@Public()`：全局守卫白名单（Phase 0-1 默认拒绝策略下显式放行）
- 登录后 cookie：httpOnly + SameSite（生产 Lax），与普通登录一致
- **生产环境必须 HTTPS**（OIDC 规范强制；`COOKIE_SECURE=true`）

---

## 八、SAML 2.0 对接（v2.0）

### 8.1 登录流程

```
用户点击登录页「使用 XX 登录」（SAML 身份源）
  → 后端 GET /api/auth/saml/:id/login（生成签名 AuthnRequest + RelayState）
  → 浏览器跳转 IdP SingleSignOnService（HTTP-POST）
  → 企业用户在 IdP 完成认证（含 IdP 侧 MFA / 条件访问策略）
  → IdP POST SAMLResponse 到 ACS：/api/auth/saml/:id/acs
  → 后端验证签名/时间窗/RelayState → 提取邮箱 → 白名单 → 建/匹配用户 → 发 httpOnly cookie
  → 跳转 Pinecone 首页（已登录）
```

### 8.2 Pinecone 侧配置（设置页 → 企业登录 → 新建 → 切 SAML 页签）

| 字段 | 填写 |
|---|---|
| 名称 | 显示名，如「ADFS 企业账号」 |
| **SP Entity ID** | 本系统 SP 标识（默认 `urn:pinecone:saml:sp`，可自定义） |
| **IdP 元数据 XML** | 从企业 IdP 导出的元数据（含 SingleSignOnService 地址与签名证书），直接粘贴 |
| 域名白名单 | 可选：`company.com`（多个逗号分隔） |

创建后界面显示 **ACS 消费地址**：`https://<Pinecone域名>/api/auth/saml/sp/acs`（复制填入 IdP 侧）。

> **SP 元数据导出**：`GET /api/auth/saml/:id/metadata` 返回本系统 SP 元数据 XML，IdP 侧支持"导入 SP 元数据"时可直接导入。

### 8.3 验证

1. 确认列表出现该身份源（启用状态）；
2. 登录页出现该身份源入口；
3. 点击后应跳转企业 IdP 登录页；
4. 完成认证后自动回跳 Pinecone（已登录）。

---

## 九、SAML IdP 配置速查

| IdP | SAML 应用新建入口 | 关键配置 | 属性映射 |
|---|---|---|---|
| **Microsoft Entra ID** | 企业应用 → 新建应用 → 添加「企业应用程序」→ 创建自己的应用 → 单一登录 → **SAML** | 标识符(SP Entity ID)：`urn:pinecone:saml:sp`；回复 URL(ACS)：`https://<域名>/api/auth/saml/sp/acs`；下载「联合元数据 XML」填入 Pinecone | 用户属性 → `user.email` 映射到 NameID/email 属性（`http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress`） |
| **ADFS** | AD FS 管理 → 信赖方信任 → 添加信赖方信任（导入 SP 元数据，或手填标识符/端点） | 标识符：`urn:pinecone:saml:sp`；断言消费端点：`https://<域名>/api/auth/saml/sp/acs`（POST）；签名：选择用于验证 SAML 响应的证书；导出信赖方元数据填入 Pinecone | 声明规则：`emailaddress`（或 mail）→ 作为登录标识 |
| **Okta** | Applications → Create App Integration → **SAML 2.0** | Single sign-on URL(ACS)：`https://<域名>/api/auth/saml/sp/acs`；Audience URI(SP Entity ID)：`urn:pinecone:saml:sp`；Name ID format：`EmailAddress`，NameID = `user.email`；导出 IdP 元数据填入 Pinecone | Attribute Statements：`email = user.email`、`displayName = user.displayName` |
| **Ping Identity** | Connections → Applications → 新建 SAML 应用 | SAML 端点(ACS)：`https://<域名>/api/auth/saml/sp/acs`；SP Entity ID：`urn:pinecone:saml:sp`；签名证书：下载并配置 | 属性映射：`email` → `user.email` |

> **通用要点**：
> 1. ACS URL 必须与 Pinecone 界面显示完全一致（含协议/域名/端口）；
> 2. SP Entity ID 两边必须一致（Pinecone 与 IdP）；
> 3. 务必让 IdP 在断言中携带 **email**（NameID 或属性）；NameID 若为邮箱也可直接识别；
> 4. 若 IdP 不自动签名，需在 IdP 侧启用"对 SAML 断言签名"（Pinecone 校验签名）；
> 5. 修改 IdP 配置后重新导出元数据并更新 Pinecone（证书轮换同理）。

---

## 十、SAML 排错速查

| 现象 | 原因与处理 |
|---|---|
| 点击身份源后 404 / 报错 | 未在 IdP 侧正确配置 ACS 或 SP Entity ID；核对 §九 速查 |
| ACS 报 `saml_assertion_invalid` | 断言签名校验失败：确认 Pinecone 填的是 **IdP 元数据**（含当前签名证书）；证书轮换后需更新 |
| 登录后提示 `domain not allowed` | 邮箱域名不在白名单：在 Pinecone 身份源配置中添加域名 |
| 提示 `no_email_in_assertion` | IdP 断言未携带 email：在 IdP 侧配置属性映射（见 §九） |
| 时间相关报错 | 服务器与 IdP 时钟偏差 >5 分钟：校准 NTP |
| 能登录但每次都新建账号 | 邮箱格式不一致（如大小写/别名）：确保 IdP 发送与已有账号一致的邮箱 |
| 其他 | 查看后端日志 `[SsoService] SAML assertion validation failed: ...` 定位具体原因 |

---

## 十一、安全说明（SAML 补充）

- **断言签名强制校验**（`WantAssertionsSigned=true`，IdP 证书来自元数据）；
- **时间窗校验**（NotBefore / NotOnOrAfter，容忍 5 分钟时钟偏差）；
- **RelayState 防 CSRF**：发起时生成随机态，回调校验且一次性消费（5 分钟过期）；
- **SP 元数据端点公开**：仅返回 SP 标识与 ACS 地址，不含任何密钥；
- **生产环境必须 HTTPS**：ACS 地址为 https，`COOKIE_SECURE=true` 同步开启。

---

## 十二、SCIM 2.0 用户与组预配（v2.2）

> SCIM 2.0（RFC 7643/7644）：企业 IdP 自动把**用户与组**同步到 Pinecone。组名映射工作区角色 → 落地 **RBAC**。
> v2.2 更新：前端提供完整配置卡（端点/Token/启用开关/**组→角色精确映射编辑**）。

### 12.1 Pinecone 侧配置（设置 → 企业登录 → SCIM 2.0 用户预配）

1. 点击「生成 / 重置 Token」（Token 仅显示一次，请立即保存）；
2. 复制 **SCIM 端点**（`{API}/api/workspaces/{wsId}/scim/v2`）与 **Token**；
3. 保持「启用」状态；
4.（可选）在「组 → 角色精确映射」中按 `组名=角色` 自定义映射（每行一个，如 `运维组=ADMIN`）。

### 12.2 IdP 侧配置（以 Entra / Okta 为例）

| IdP | 入口 | 配置 |
|---|---|---|
| **Microsoft Entra ID** | 企业应用 → 预配 → 自动预配 | 预配模式：SCIM；租户 URL 填 Pinecone SCIM 端点；机密令牌填 Token；点击「测试连接」→ 保存 → 启用预配（用户/组） |
| **Okta** | Applications → Provisioning | SCIM 2.0 配置同上（Tenant URL + Bearer token） |

- 属性映射：`userName = user.email`（**登录标识**）、`displayName = user.displayName`、`active = active`
- 同步周期：Entra 默认 40 分钟；可手动「按需预配」测试单个用户

### 12.3 组 → 角色映射（RBAC）

- **组名规则**：组名**以 `-ADMIN` / `-MEMBER` / `-VIEWER` 结尾**（或全名等于角色名）自动映射对应工作区角色；
  - 例：组 `Pinecone-ADMIN` → 成员获得 ADMIN；`Pinecone-VIEWER` → VIEWER；其余默认 MEMBER。
- **精确映射（优先）**：可在 Pinecone 侧「组 → 角色精确映射」按 `组名=角色` 自定义（如 `运维组=ADMIN`），**精确映射优先级高于后缀规则**；
- 成员**加入组** → 自动获得组角色（覆盖原角色）；组更新成员列表 → 重新同步角色（仅活跃用户生效，停用用户跳过防异常授权）；
- **删除用户**（IdP 移除/删除）→ 从工作区移除成员（账号保留防审计丢失）；**停用**（active=false）→ 禁用登录。

### 12.4 SCIM 端点清单

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/scim/v2/ServiceProviderConfig` · `/Schemas` · `/ResourceTypes` | 能力/模式声明（IdP 探测用） |
| GET/POST | `/scim/v2/Users` | 列表（支持 `filter=userName eq "x"`）/ 创建 |
| GET/PUT/PATCH/DELETE | `/scim/v2/Users/:id` | 读 / 全量 / 部分更新（active/email）/ 删除 |
| GET/POST | `/scim/v2/Groups` | 列表 / 创建 |
| GET/PUT/PATCH/DELETE | `/scim/v2/Groups/:id` | 读 / 全量 / 部分更新（成员）/ 删除 |

所有端点 `Authorization: Bearer <Token>`；未启用或 token 错误返回 401。

### 12.5 排错

| 现象 | 处理 |
|---|---|
| IdP「测试连接」失败 | 核对端点 URL 完整（含 `/scim/v2`）与 Token；确认 Pinecone 端 SCIM 处于启用状态 |
| 用户不同步 | 属性映射 userName 未绑定邮箱；检查 IdP 预配日志（Entra: 预配日志） |
| 角色不对 | 组名未按 `-ADMIN/-MEMBER/-VIEWER` 规则命名；组更新成员后需重新推送（PATCH 组）触发同步 |
| 401 | Token 已重置或 SCIM 被停用：重新生成并在 IdP 更新 |

---

## 十三、安全说明（SCIM 补充）

- **Bearer token**：sha256 哈希存储，明文仅生成时返回一次（与 SSO clientSecret 同策略）；
- **组角色同步**仅对**活跃用户**生效（停用用户跳过，防异常授权）；
- 删除用户不物理删除账号（仅移出工作区），审计数据完整。
