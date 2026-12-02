import { Button } from "@shared/components/ui/button";
import { useState } from "react";
import { useTranslation } from "react-i18next";

const PREPARE_RELAY = `git clone https://github.com/Chinachani/567-agent.git
cd 567-agent
bun install --frozen-lockfile
bun x turbo run build --filter=@567agent/remote-control --filter=@567agent/remote-desktop
bun run --cwd apps/remote-relay deploy:dry --name my-567-relay`;

const DEPLOY_RELAY = `cd apps/remote-relay
bunx wrangler login
bunx wrangler whoami
bunx wrangler deploy --name my-567-relay`;

export function RemoteRelaySetupGuide(): JSX.Element {
	const { t } = useTranslation("settings");
	const [copyStatus, setCopyStatus] = useState<"copied" | "failed">();
	const copy = async (text: string): Promise<void> => {
		try {
			await navigator.clipboard.writeText(text);
			setCopyStatus("copied");
		} catch {
			setCopyStatus("failed");
		}
	};
	const prompt = t("remote.selfHost.prompt");
	const codeStyle = "mt-2 rounded-md bg-muted/40 p-3 font-mono text-[12px] whitespace-pre-wrap break-words";

	return (
		<details className="mt-2 border-t border-border/50 pt-2">
			<summary className="cursor-pointer rounded-md py-1 text-[12px] font-medium text-foreground focus-visible:outline focus-visible:outline-1 focus-visible:outline-ring">
				{t("remote.selfHost.title")}
			</summary>
			<div className="space-y-4 py-3 text-[12px] leading-relaxed text-muted-foreground">
				<p>{t("remote.selfHost.requirements")}</p>
				<div>
					<h3 className="font-medium text-foreground">{t("remote.selfHost.manual")}</h3>
					<ol className="mt-2 list-decimal space-y-3 pl-5">
						<li>
							{t("remote.selfHost.prepare")}
							<pre className={codeStyle}>{PREPARE_RELAY}</pre>
							<Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => void copy(PREPARE_RELAY)}>
								{t("remote.selfHost.copyPrepare")}
							</Button>
						</li>
						<li>
							{t("remote.selfHost.deploy")}
							<pre className={codeStyle}>{DEPLOY_RELAY}</pre>
							<Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => void copy(DEPLOY_RELAY)}>
								{t("remote.selfHost.copyDeploy")}
							</Button>
						</li>
						<li>{t("remote.selfHost.verify")}</li>
						<li>{t("remote.selfHost.connect")}</li>
					</ol>
				</div>
				<div>
					<h3 className="font-medium text-foreground">{t("remote.selfHost.ai")}</h3>
					<p className="mt-1">{t("remote.selfHost.aiHint")}</p>
					<blockquote className="mt-2 rounded-md bg-muted/40 p-3">{prompt}</blockquote>
					<Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => void copy(prompt)}>
						{t("remote.selfHost.copyPrompt")}
					</Button>
				</div>
				<div role="status">{copyStatus && t(`remote.selfHost.${copyStatus}`)}</div>
			</div>
		</details>
	);
}
