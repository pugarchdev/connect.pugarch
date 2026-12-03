import mongoose from 'mongoose';
import ChatbotFlow, { IFlowStep } from '../models/ChatbotFlow';
import Company from '../models/Company';
import CompanyWhatsAppConfig from '../models/CompanyWhatsAppConfig';
import { Module } from '../config/constants';

export function buildVisualNodesAndEdges(steps: IFlowStep[]) {
  const stepTypeToNodeType = (stepType: IFlowStep['stepType']): string => {
    switch (stepType) {
      case 'start': return 'start';
      case 'message': return 'textMessage';
      case 'buttons': return 'buttonMessage';
      case 'list': return 'listMessage';
      case 'input': return 'userInput';
      case 'media': return 'mediaMessage';
      case 'condition': return 'condition';
      case 'api_call': return 'apiCall';
      case 'delay': return 'delay';
      case 'assign_department': return 'assignDepartment';
      case 'dynamic_response': return 'dynamicResponse';
      case 'end': return 'end';
      default: return 'textMessage';
    }
  };

  const nodes = steps.map((step, index) => ({
    id: step.stepId,
    type: stepTypeToNodeType(step.stepType),
    position: { x: 250, y: index * 160 },
    data: {
      label: step.stepName,
      messageText: step.messageText,
      messageTextTranslations: step.messageTextTranslations || {},
      ...(step.buttons ? {
        buttons: step.buttons.map((b) => ({
          id: b.id,
          text: b.title,
          titleTranslations: b.titleTranslations || {},
        })),
      } : {}),
      ...(step.listConfig ? {
        buttonText: step.listConfig.buttonText,
        isDynamic: step.listConfig.listSource === 'departments',
        sections: step.listConfig.sections || [],
      } : {}),
      ...(step.inputConfig ? {
        inputType: step.inputConfig.inputType,
        saveToField: step.inputConfig.saveToField,
        validation: step.inputConfig.validation,
        placeholder: step.inputConfig.placeholder,
      } : {}),
    },
  }));

  const edges: Array<{ id: string; source: string; target: string; sourceHandle?: string }> = [];
  for (const step of steps) {
    if (step.nextStepId) {
      edges.push({
        id: `e_${step.stepId}_${step.nextStepId}`,
        source: step.stepId,
        target: step.nextStepId,
      });
    }
    if (step.buttons?.length) {
      for (const btn of step.buttons) {
        if (btn.nextStepId) {
          edges.push({
            id: `e_${step.stepId}_${btn.id}_${btn.nextStepId}`,
            source: step.stepId,
            sourceHandle: btn.id,
            target: btn.nextStepId,
          });
        }
      }
    }
    if (step.inputConfig?.nextStepId && step.inputConfig.nextStepId !== step.nextStepId) {
      edges.push({
        id: `e_${step.stepId}_input_${step.inputConfig.nextStepId}`,
        source: step.stepId,
        target: step.inputConfig.nextStepId,
      });
    }
    if (step.listConfig?.sections?.length) {
      for (const sec of step.listConfig.sections) {
        for (const row of sec.rows || []) {
          if (row.nextStepId) {
            edges.push({
              id: `e_${step.stepId}_${row.id}_${row.nextStepId}`,
              source: step.stepId,
              sourceHandle: row.id,
              target: row.nextStepId,
            });
          }
        }
      }
    }
  }

  return { nodes, edges };
}

function buildStarterGrievanceSteps(companyName: string): IFlowStep[] {
  return [
    {
      stepId: 'start',
      stepType: 'start',
      stepName: 'Welcome',
      nextStepId: 'main_menu',
    },
    {
      stepId: 'main_menu',
      stepType: 'buttons',
      stepName: 'Main Menu',
      messageText: `Welcome to *${companyName}*!\n\nHow can we help you today?`,
      buttons: [
        { id: 'menu_grievance', title: 'Submit Grievance', nextStepId: 'ask_name', action: 'next' },
        { id: 'menu_track', title: 'Track Status', nextStepId: 'track_ref', action: 'next' },
      ],
    },
    {
      stepId: 'ask_name',
      stepType: 'input',
      stepName: 'Ask Name',
      messageText: 'Please enter your *Full Name*:',
      inputConfig: {
        inputType: 'text',
        validation: { required: true, minLength: 2, maxLength: 100 },
        saveToField: 'citizenName',
        nextStepId: 'select_department',
      },
    },
    {
      stepId: 'select_department',
      stepType: 'list',
      stepName: 'Select Department',
      messageText: 'Please choose the *Department* related to your grievance:',
      listConfig: {
        listSource: 'departments',
        buttonText: 'Choose Department',
        sections: [],
      },
      nextStepId: 'ask_description',
    },
    {
      stepId: 'ask_description',
      stepType: 'input',
      stepName: 'Grievance Details',
      messageText: 'Please describe your grievance in detail:',
      inputConfig: {
        inputType: 'text',
        validation: { required: true, minLength: 5, maxLength: 1000 },
        saveToField: 'description',
        nextStepId: 'grievance_confirm',
      },
    },
    {
      stepId: 'grievance_confirm',
      stepType: 'buttons',
      stepName: 'Confirm Grievance',
      messageText: 'Please review and confirm your grievance submission:\n\n*Name:* {citizenName}\n*Details:* {description}',
      buttons: [
        { id: 'confirm_yes', title: 'Confirm & Submit', nextStepId: 'grievance_success', action: 'next' },
        { id: 'cancel_grv', title: 'Cancel', nextStepId: 'main_menu', action: 'next' },
      ],
    },
    {
      stepId: 'grievance_success',
      stepType: 'end',
      stepName: 'Grievance Submitted',
      messageText: '✅ Thank you! Your grievance has been registered.\n\n*Reference ID:* {grievanceId}\n\nType *Hi* anytime to return to the main menu.',
    },
    {
      stepId: 'track_ref',
      stepType: 'input',
      stepName: 'Enter Reference ID',
      messageText: 'Please enter your *Grievance or Appointment Reference ID* (e.g. GRV000001):',
      inputConfig: {
        inputType: 'text',
        validation: { required: true, minLength: 3, maxLength: 50 },
        saveToField: 'refNumber',
        nextStepId: 'track_result',
      },
    },
    {
      stepId: 'track_result',
      stepType: 'end',
      stepName: 'Tracking Result',
      messageText: '📋 *Status Details*\n\n*Reference:* {refNumber}\n*Status:* {status}\n*Department:* {departmentName}',
    },
  ];
}

function buildStarterAppointmentSteps(companyName: string): IFlowStep[] {
  return [
    {
      stepId: 'start',
      stepType: 'start',
      stepName: 'Start Appointment',
      nextStepId: 'appt_name',
    },
    {
      stepId: 'appt_name',
      stepType: 'input',
      stepName: 'Applicant Name',
      messageText: `Book an appointment with *${companyName}*.\n\nPlease enter your *Full Name*:`,
      inputConfig: {
        inputType: 'text',
        validation: { required: true, minLength: 2, maxLength: 100 },
        saveToField: 'citizenName',
        nextStepId: 'appt_purpose',
      },
    },
    {
      stepId: 'appt_purpose',
      stepType: 'input',
      stepName: 'Appointment Purpose',
      messageText: 'Please enter the *purpose* of your visit:',
      inputConfig: {
        inputType: 'text',
        validation: { required: true, minLength: 3, maxLength: 300 },
        saveToField: 'purpose',
        nextStepId: 'appointment_confirm',
      },
    },
    {
      stepId: 'appointment_confirm',
      stepType: 'buttons',
      stepName: 'Confirm Appointment',
      messageText: 'Confirm appointment request?\n\n*Name:* {citizenName}\n*Purpose:* {purpose}',
      buttons: [
        { id: 'appt_confirm_yes', title: 'Confirm Request', nextStepId: 'appointment_submitted', action: 'next' },
        { id: 'cancel_appt', title: 'Cancel', nextStepId: 'appt_cancelled', action: 'next' },
      ],
    },
    {
      stepId: 'appointment_submitted',
      stepType: 'end',
      stepName: 'Appointment Submitted',
      messageText: '✅ Your appointment request has been submitted.\n\n*Reference ID:* {appointmentId}',
    },
    {
      stepId: 'appt_cancelled',
      stepType: 'end',
      stepName: 'Cancelled',
      messageText: 'Appointment request cancelled. Type *Hi* to start again.',
    },
  ];
}

function buildStarterTrackingSteps(): IFlowStep[] {
  return [
    {
      stepId: 'start',
      stepType: 'start',
      stepName: 'Start Tracking',
      nextStepId: 'track_ref',
    },
    {
      stepId: 'track_ref',
      stepType: 'input',
      stepName: 'Enter Reference ID',
      messageText: 'Please enter your *Reference ID* to check current status:',
      inputConfig: {
        inputType: 'text',
        validation: { required: true, minLength: 3, maxLength: 50 },
        saveToField: 'refNumber',
        nextStepId: 'track_result',
      },
    },
    {
      stepId: 'track_result',
      stepType: 'end',
      stepName: 'Status Result',
      messageText: '📋 *Status Details*\n\n*Reference:* {refNumber}\n*Status:* {status}\n*Department:* {departmentName}',
    },
  ];
}

/**
 * Generate starter flows for a company based on its enabled modules and languages.
 */
export async function generateDefaultFlows(companyId: string | mongoose.Types.ObjectId, createdBy: mongoose.Types.ObjectId): Promise<void> {
  try {
    const companyObjectId = typeof companyId === 'string'
      ? (mongoose.Types.ObjectId.isValid(companyId) ? new mongoose.Types.ObjectId(companyId) : companyId)
      : companyId;

    const company = await Company.findById(companyObjectId);
    if (!company) {
      throw new Error(`Company not found: ${companyId}`);
    }

    const supportedLanguages = company.selectedLanguages?.length ? company.selectedLanguages : ['en'];
    const enabledModules = company.enabledModules || [];

    const specs: Array<{
      flowName: string;
      flowDescription: string;
      flowType: 'grievance' | 'appointment' | 'tracking';
      isActive: boolean;
      steps: IFlowStep[];
      triggers: Array<{ triggerType: 'keyword'; triggerValue: string; startStepId: string }>;
    }> = [];

    const grievanceSteps = buildStarterGrievanceSteps(company.name);
    specs.push({
      flowName: `${company.name} Starter Flow`,
      flowDescription: 'Starter grievance submission and status tracking chatbot flow.',
      flowType: 'grievance',
      isActive: true,
      steps: grievanceSteps,
      triggers: [
        { triggerType: 'keyword', triggerValue: 'hi', startStepId: 'start' },
        { triggerType: 'keyword', triggerValue: 'hello', startStepId: 'start' },
        { triggerType: 'keyword', triggerValue: 'menu', startStepId: 'start' },
        { triggerType: 'keyword', triggerValue: 'grievance', startStepId: 'start' },
      ],
    });

    if (enabledModules.includes(Module.APPOINTMENT)) {
      specs.push({
        flowName: `${company.name} Appointment Flow`,
        flowDescription: 'Starter appointment booking chatbot flow.',
        flowType: 'appointment',
        isActive: false,
        steps: buildStarterAppointmentSteps(company.name),
        triggers: [
          { triggerType: 'keyword', triggerValue: 'appointment', startStepId: 'start' },
        ],
      });
    }

    specs.push({
      flowName: `${company.name} Tracking Flow`,
      flowDescription: 'Starter status tracking chatbot flow.',
      flowType: 'tracking',
      isActive: false,
      steps: buildStarterTrackingSteps(),
      triggers: [
        { triggerType: 'keyword', triggerValue: 'track', startStepId: 'start' },
      ],
    });

    let primaryFlow: any = null;
    for (const spec of specs) {
      const { nodes, edges } = buildVisualNodesAndEdges(spec.steps);
      const created = await ChatbotFlow.create({
        companyId: company._id,
        flowName: spec.flowName,
        flowDescription: spec.flowDescription,
        flowType: spec.flowType,
        isActive: spec.isActive,
        startStepId: 'start',
        steps: spec.steps,
        triggers: spec.triggers,
        supportedLanguages,
        defaultLanguage: 'en',
        nodes,
        edges,
        createdBy,
      });
      if (spec.isActive && !primaryFlow) {
        primaryFlow = created;
      }
    }

    if (primaryFlow) {
      const waConfig = await CompanyWhatsAppConfig.findOne({ companyId: company._id });
      if (waConfig && (!waConfig.activeFlows || waConfig.activeFlows.length === 0)) {
        waConfig.activeFlows = [{
          flowId: primaryFlow._id,
          flowType: primaryFlow.flowType,
          isActive: true,
          priority: 0,
        }] as any;
        await waConfig.save();
      }
    }

    console.log(`✅ Generated ${specs.length} starter flow(s) for company: ${company.name} (${company.companyId})`);
  } catch (error: any) {
    console.error('❌ Error generating default flows:', error);
    throw error;
  }
}

/**
 * Check if default flows exist for a company
 */
export async function hasDefaultFlows(companyId: string | mongoose.Types.ObjectId): Promise<boolean> {
  try {
    const companyObjectId = typeof companyId === 'string'
      ? (mongoose.Types.ObjectId.isValid(companyId) ? new mongoose.Types.ObjectId(companyId) : companyId)
      : companyId;

    const existingFlow = await ChatbotFlow.findOne({
      companyId: companyObjectId,
      flowType: { $in: ['grievance', 'appointment', 'tracking'] }
    });

    return !!existingFlow;
  } catch (error) {
    console.error('❌ Error checking default flows:', error);
    return false;
  }
}
