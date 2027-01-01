import { CloudAuthBoot } from "@shared/components/cloud-slots";
import { Api567AuthGate } from "./domains/api567";
import { SessionViewerWindow, SessionWindowLayout } from "./root-layout/SessionWindowLayout";
import { RootLayoutView } from "./root-layout/RootLayoutView";
import { useIdleRoutePrefetch } from "./root-layout/useIdleRoutePrefetch";
import { useRootLayoutModel } from "./root-layout/useRootLayoutModel";

export function RootLayout(): JSX.Element {
	if (window.agent567.window.isSessionViewer) return <SessionViewerWindow />;
	if (window.agent567.window.isSessionWindow) {
		return (
			<Api567AuthGate>
				<SessionWindowLayout />
			</Api567AuthGate>
		);
	}
	return <MainLayout />;
}

function MainLayout(): JSX.Element {
	const model = useRootLayoutModel();
	useIdleRoutePrefetch();
	return (
		<>
			{/* 云会话生命周期：全树只挂这一处；lite 构建渲染 null */}
			<CloudAuthBoot />
			<Api567AuthGate>
				<RootLayoutView model={model} />
			</Api567AuthGate>
		</>
	);
}
