import { ProcessManager } from "../acp/ProcessManager";
import { DiagnosticsService } from "../services/DiagnosticsService";
import { BUILT_IN_PROVIDER_DESCRIPTORS, GenericAcpProvider } from "./GenericAcpProvider";

export class AntigravityProvider extends GenericAcpProvider {
  constructor(processManager: ProcessManager, diagnostics: DiagnosticsService) {
    const descriptor = BUILT_IN_PROVIDER_DESCRIPTORS[0]!;
    super(descriptor, processManager, diagnostics);
  }
}
