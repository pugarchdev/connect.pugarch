import fsmSaafaiV2ChatbotFlow from "./flow-templates/fsm_saafai_v2_chatbot_flow.json";
import pugarchFlow from "./flow-templates/pugarch_flow.json";
import pugarchFsmReportsFlow from "./flow-templates/pugarch_fsm_reports_flow.json";
import collectorateJharsugudaFlow from "./flow-templates/collectorate_jharsuguda_flow.json";
import dfoFlow from "./flow-templates/dfo_flow.json";

export interface BundledFlowTemplate {
  id: string;
  name: string;
  description: string;
  companyLabel: string;
  languages: string[];
  nodeCount: number;
  edgeCount: number;
  flow: Record<string, any>;
}

function buildEntry(
  id: string,
  companyLabel: string,
  languages: string[],
  raw: any
): BundledFlowTemplate {
  return {
    id,
    name: raw?.metadata?.name || id,
    description: raw?.metadata?.description || "",
    companyLabel,
    languages,
    nodeCount: Array.isArray(raw?.nodes) ? raw.nodes.length : 0,
    edgeCount: Array.isArray(raw?.edges) ? raw.edges.length : 0,
    flow: raw as Record<string, any>,
  };
}

export const BUNDLED_FLOW_TEMPLATES: BundledFlowTemplate[] = [
  buildEntry("fsm_saafai_v2_chatbot_flow", "PugArch (FSM & Saafai v2 Reports)", ["en"], fsmSaafaiV2ChatbotFlow),
  buildEntry("pugarch_flow", "PugArch Technology Pvt Ltd", ["en", "hi", "or"], pugarchFlow),
  buildEntry("pugarch_fsm_reports_flow", "PugArch (FSM Reports + Grievance)", ["en", "hi", "or"], pugarchFsmReportsFlow),
  buildEntry("collectorate_jharsuguda_flow", "Collectorate Jharsuguda", ["en", "hi", "or"], collectorateJharsugudaFlow),
  buildEntry("dfo_flow", "East Bhanupratappur Forest Division", ["hi"], dfoFlow),
];
