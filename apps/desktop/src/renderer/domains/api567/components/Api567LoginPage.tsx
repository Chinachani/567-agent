import { Api567TopupModal } from "./Api567TopupModal";
import { Button } from "@shared/components/ui/button";
import { Input } from "@shared/components/ui/input";
import { BrandIcon } from "@shared/components/BrandIcon";
import React, { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi567 } from "../hooks/useApi567";
import { ServiceRouteSettings } from "./ServiceRouteSettings";

export function Api567LoginPage(): JSX.Element {
	const { t } = useTranslation("settings");
	const { loginWithAccessToken, loginWithPassword, sendVerificationCode, register, setTopupModalOpen, loading } =
		useApi567();

	const [loginMethod, setLoginMethod] = useState<"token" | "account">("token");
	const [registering, setRegistering] = useState(false);
	const activeTab = registering ? "register" : loginMethod;
	const [token, setToken] = useState("");
	const [username, setUsername] = useState("");
	const [password, setPassword] = useState("");

	// 注册字段
	const [regUsername, setRegUsername] = useState("");
	const [regEmail, setRegEmail] = useState("");
	const [regCode, setRegCode] = useState("");
	const [regPassword, setRegPassword] = useState("");
	const [regConfirmPassword, setRegConfirmPassword] = useState("");
	const [regAffCode, setRegAffCode] = useState("");
	const [sendingCode, setSendingCode] = useState(false);
	const [cooldown, setCooldown] = useState(0);

	const [errorMsg, setErrorMsg] = useState<string | null>(null);
	const alertRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (errorMsg) alertRef.current?.scrollIntoView?.({ block: "nearest" });
	}, [errorMsg]);

	// 验证码倒计时
	useEffect(() => {
		if (cooldown <= 0) return;
		const timer = setTimeout(() => setCooldown((c) => c - 1), 1000);
		return () => clearTimeout(timer);
	}, [cooldown]);

	const handleTokenSubmit = async (e: React.FormEvent) => {
		e.preventDefault();
		setErrorMsg(null);
		const clean = token.trim();
		if (!clean) {
			setErrorMsg(t("api567Login.tokenRequired"));
			return;
		}
		const res = await loginWithAccessToken(clean);
		if (!res.success) {
			setErrorMsg(res.message || t("api567Login.tokenFailed"));
		}
	};

	const handleAccountSubmit = async (e: React.FormEvent) => {
		e.preventDefault();
		setErrorMsg(null);
		if (!username.trim() || !password.trim()) {
			setErrorMsg(t("api567Login.credentialsRequired"));
			return;
		}
		const res = await loginWithPassword(username.trim(), password.trim());
		if (!res.success) {
			setErrorMsg(res.message || t("api567Login.loginFailed"));
		}
	};

	const handleSendCode = async () => {
		if (cooldown > 0 || sendingCode) return;
		if (!regEmail.trim()) {
			setErrorMsg(t("api567Login.emailRequired"));
			return;
		}
		setErrorMsg(null);
		setSendingCode(true);
		try {
			const res = await sendVerificationCode(regEmail.trim());
			if (res.success) {
				setCooldown(60);
			} else {
				setErrorMsg(res.message || t("api567Login.codeFailed"));
			}
		} finally {
			setSendingCode(false);
		}
	};

	const handleRegisterSubmit = async (e: React.FormEvent) => {
		e.preventDefault();
		setErrorMsg(null);
		if (!regUsername.trim() || !regEmail.trim() || !regCode.trim() || !regPassword.trim()) {
			setErrorMsg(t("api567Login.registrationRequired"));
			return;
		}
		if (regPassword.length < 8) {
			setErrorMsg(t("api567Login.passwordLength"));
			return;
		}
		if (regPassword !== regConfirmPassword) {
			setErrorMsg(t("api567Login.passwordMismatch"));
			return;
		}
		const res = await register({
			username: regUsername.trim(),
			password: regPassword.trim(),
			email: regEmail.trim(),
			verification_code: regCode.trim(),
			aff_code: regAffCode.trim() || undefined,
		});
		if (!res.success) {
			setErrorMsg(res.message || t("api567Login.registrationFailed"));
		}
	};

	function selectTab(tab: "token" | "account" | "register") {
		if (tab !== "register") setLoginMethod(tab);
		setRegistering(tab === "register");
		setErrorMsg(null);
	}

	return (
		<div className="flex h-screen w-full flex-col overflow-y-auto bg-background text-foreground">
			<div className="drag-region h-12 shrink-0" />
			<div className="mx-auto my-auto w-full max-w-lg px-4 pb-8">
				<div className="rounded-xl border border-border/50 bg-card/50 p-4 sm:p-6">
					<div className="mb-5 flex items-center gap-3">
						<BrandIcon className="size-11 shrink-0" />
						<div>
							<h1 className="text-[20px] font-semibold tracking-tight">567 Agent</h1>
							<p className="text-muted-foreground text-xs">{t("api567Login.subtitle")}</p>
						</div>
					</div>
					<ServiceRouteSettings />
					<div className="mb-4 flex rounded-lg bg-muted/60 p-1 text-xs">
						{(["token", "account", "register"] as const).map((tab) => (
							<button
								key={tab}
								type="button"
								aria-pressed={activeTab === tab}
								disabled={loading || sendingCode}
								onClick={() => selectTab(tab)}
								className="flex-1 rounded-md px-1 py-2 font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-1 focus-visible:outline-ring aria-pressed:bg-background aria-pressed:text-foreground"
							>
								{t(`api567Login.${tab}Tab`)}
							</button>
						))}
					</div>

					{/* 错误提示条 */}
					{errorMsg && (
						<div
							ref={alertRef}
							role="alert"
							className="mb-4 break-words rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-destructive text-xs leading-relaxed animate-in fade-in duration-200"
						>
							{errorMsg}
						</div>
					)}

					{/* 1. 账户令牌登录表单 */}
					{activeTab === "token" && (
						<form onSubmit={handleTokenSubmit} className="flex flex-col gap-4">
							<div>
								<div className="mb-1.5 text-xs">
									<label htmlFor="login-token" className="font-medium text-foreground">
										{t("api567Login.tokenLabel")}
									</label>
								</div>
								<Input
									id="login-token"
									autoComplete="off"
									type="password"
									placeholder={t("api567Login.tokenPlaceholder")}
									value={token}
									onChange={(e) => setToken(e.target.value)}
									disabled={loading}
									autoFocus
									required
									className="h-10"
								/>
								<p className="mt-1.5 text-[11px] text-muted-foreground leading-relaxed">
									{t("api567Login.tokenHint")}
								</p>
							</div>

							<Button type="submit" disabled={loading} className="mt-1 h-10 w-full gap-2 font-semibold">
								{loading ? (
									<>
										<span className="inline-block h-4 w-4 animate-spin rounded-full border border-current border-t-transparent" />
										<span>{t("api567Login.verifying")}</span>
									</>
								) : (
									<>
										<span>{t("api567Login.tokenSubmit")}</span>
										<span aria-hidden="true" className="icon-[solar--arrow-right-linear] size-4" />
									</>
								)}
							</Button>
						</form>
					)}

					{/* 2. 账号密码登录表单 */}
					{activeTab === "account" && (
						<form onSubmit={handleAccountSubmit} className="flex flex-col gap-3.5">
							<div>
								<label htmlFor="login-username" className="mb-1.5 block font-medium text-foreground text-xs">
									{t("api567Login.usernameLabel")}
								</label>
								<Input
									id="login-username"
									autoComplete="username"
									type="text"
									placeholder={t("api567Login.usernamePlaceholder")}
									value={username}
									onChange={(e) => setUsername(e.target.value)}
									disabled={loading}
									autoFocus
									required
									className="h-10"
								/>
							</div>

							<div>
								<div className="mb-1.5 text-xs">
									<label htmlFor="login-password" className="font-medium text-foreground">
										{t("api567Login.passwordLabel")}
									</label>
								</div>
								<Input
									id="login-password"
									autoComplete="current-password"
									type="password"
									placeholder={t("api567Login.passwordPlaceholder")}
									value={password}
									onChange={(e) => setPassword(e.target.value)}
									disabled={loading}
									required
									className="h-10"
								/>
							</div>

							<Button type="submit" disabled={loading} className="mt-2 h-10 w-full gap-2 font-semibold">
								{loading ? (
									<>
										<span className="inline-block h-4 w-4 animate-spin rounded-full border border-current border-t-transparent" />
										<span>{t("api567Login.loggingIn")}</span>
									</>
								) : (
									<>
										<span>{t("api567Login.loginSubmit")}</span>
										<span aria-hidden="true" className="icon-[solar--arrow-right-linear] size-4" />
									</>
								)}
							</Button>
						</form>
					)}

					{/* 3. 注册新账号表单 */}
					{activeTab === "register" && (
						<form onSubmit={handleRegisterSubmit} className="flex flex-col gap-3">
							<div>
								<label htmlFor="login-new-username" className="mb-1 block font-medium text-foreground text-xs">
									{t("api567Login.newUsername")}
								</label>
								<Input
									id="login-new-username"
									autoComplete="username"
									type="text"
									placeholder={t("api567Login.newUsernamePlaceholder")}
									value={regUsername}
									onChange={(e) => setRegUsername(e.target.value)}
									disabled={loading}
									required
									className="h-9 text-xs"
								/>
							</div>

							<div>
								<label htmlFor="login-email" className="mb-1 block font-medium text-foreground text-xs">
									{t("api567Login.email")}
								</label>
								<div className="flex gap-2">
									<Input
										id="login-email"
										autoComplete="email"
										type="email"
										placeholder={t("api567Login.emailPlaceholder")}
										value={regEmail}
										onChange={(e) => setRegEmail(e.target.value)}
										disabled={loading || sendingCode || cooldown > 0}
										required
										className="h-9 min-w-0 flex-1 text-xs"
									/>
									<Button
										type="button"
										variant="outline"
										disabled={loading || cooldown > 0 || sendingCode}
										onClick={handleSendCode}
										className="h-9 shrink-0 px-3 text-xs"
									>
										{sendingCode
											? t("api567Login.sendingCode")
											: cooldown > 0
												? `${cooldown}s`
												: t("api567Login.getCode")}
									</Button>
								</div>
							</div>

							<div>
								<label htmlFor="login-code" className="mb-1 block font-medium text-foreground text-xs">
									{t("api567Login.codeLabel")}
								</label>
								<Input
									id="login-code"
									inputMode="numeric"
									autoComplete="one-time-code"
									type="text"
									placeholder={t("api567Login.codePlaceholder")}
									value={regCode}
									onChange={(e) => setRegCode(e.target.value)}
									disabled={loading}
									required
									className="h-9 text-xs font-mono"
								/>
							</div>

							<div className="grid gap-2 min-[440px]:grid-cols-2">
								<div>
									<label
										htmlFor="login-new-password"
										className="mb-1 block font-medium text-foreground text-xs"
									>
										{t("api567Login.newPassword")}
									</label>
									<Input
										id="login-new-password"
										autoComplete="new-password"
										type="password"
										placeholder={t("api567Login.newPasswordPlaceholder")}
										value={regPassword}
										onChange={(e) => setRegPassword(e.target.value)}
										disabled={loading}
										required
										className="h-9 text-xs"
									/>
								</div>
								<div>
									<label
										htmlFor="login-confirm-password"
										className="mb-1 block font-medium text-foreground text-xs"
									>
										{t("api567Login.confirmPassword")}
									</label>
									<Input
										id="login-confirm-password"
										autoComplete="new-password"
										type="password"
										placeholder={t("api567Login.confirmPasswordPlaceholder")}
										value={regConfirmPassword}
										onChange={(e) => setRegConfirmPassword(e.target.value)}
										disabled={loading}
										required
										className="h-9 text-xs"
									/>
								</div>
							</div>

							<div>
								<label htmlFor="login-invitation" className="mb-1 block font-medium text-foreground text-xs">
									{t("api567Login.invitation")}
								</label>
								<Input
									id="login-invitation"
									autoComplete="off"
									type="text"
									placeholder={t("api567Login.invitationPlaceholder")}
									value={regAffCode}
									onChange={(e) => setRegAffCode(e.target.value)}
									disabled={loading}
									className="h-9 text-xs font-mono"
								/>
							</div>

							<Button type="submit" disabled={loading} className="mt-2 h-10 w-full gap-2 font-semibold">
								{loading ? (
									<>
										<span className="inline-block h-4 w-4 animate-spin rounded-full border border-current border-t-transparent" />
										<span>{t("api567Login.registering")}</span>
									</>
								) : (
									<>
										<span>{t("api567Login.registerSubmit")}</span>
										<span aria-hidden="true" className="icon-[solar--arrow-right-linear] size-4" />
									</>
								)}
							</Button>
						</form>
					)}

					<div className="mt-4 flex flex-wrap items-center justify-center gap-2 border-t border-border/50 pt-3">
						{registering && (
							<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={loading || sendingCode}
								onClick={() => selectTab(loginMethod)}
							>
								{t("api567Login.back")}
							</Button>
						)}
						<Button
							type="button"
							variant="ghost"
							size="sm"
							className="text-muted-foreground"
							onClick={() => setTopupModalOpen(true)}
						>
							{t("api567Login.topup")}
						</Button>
					</div>
				</div>
			</div>
			<Api567TopupModal />
		</div>
	);
}
