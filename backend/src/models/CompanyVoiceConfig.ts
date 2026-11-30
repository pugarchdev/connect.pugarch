import mongoose, { Document, Model, Schema } from 'mongoose';

export type VoiceTriggerKey = 'citizen_grievance_created' | 'officer_grievance_alert';

export type VoiceActionType =
  | 'WHATSAPP_DISPATCH'
  | 'EMAIL_DISPATCH'
  | 'SMS_DISPATCH'
  | 'CALLBACK_WEBHOOK'
  | 'ESCALATE'
  | 'OPT_OUT'
  | 'REPEAT';

export interface IVoiceKeypadAction {
  digit: string;
  label: string;
  actionType: VoiceActionType;
  actionKey?: string;
  spokenReply: {
    en: string;
    hi?: string;
  };
  fireWebhook?: boolean;
}

export interface IVoiceTriggerConfig {
  enabled: boolean;
  scripts: {
    en: string;
    hi?: string;
  };
  keypadActions: IVoiceKeypadAction[];
}

export interface ICompanyVoiceConfig extends Document {
  companyId: mongoose.Types.ObjectId;
  enabled: boolean;
  voice: string;
  defaultLanguage: string;
  monthlyCallLimit: number;
  monthlyUsage: {
    monthKey: string;
    count: number;
  };
  triggers: {
    citizen_grievance_created: IVoiceTriggerConfig;
    officer_grievance_alert: IVoiceTriggerConfig;
  };
  updatedBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

export function buildDefaultVoiceTriggers(): {
  citizen_grievance_created: IVoiceTriggerConfig;
  officer_grievance_alert: IVoiceTriggerConfig;
} {
  return {
    citizen_grievance_created: {
      enabled: true,
      scripts: {
        en: 'Hello {{citizenName}}. Your grievance has been submitted successfully at {{companyName}}. Your grievance ID is {{grievanceCode}}. To check the status of your grievance on WhatsApp, press 1. To listen to this message again, press 9.',
        hi: 'नमस्ते {{citizenName}}। {{companyName}} में आपकी शिकायत सफलतापूर्वक दर्ज हो गई है। आपका शिकायत क्रमांक {{grievanceCode}} है। व्हाट्सएप पर अपनी शिकायत की स्थिति जानने के लिए 1 दबाएं। यह संदेश दोबारा सुनने के लिए 9 दबाएं।',
      },
      keypadActions: [
        {
          digit: '1',
          label: 'Send Status on WhatsApp',
          actionType: 'WHATSAPP_DISPATCH',
          actionKey: 'citizen_send_status_whatsapp',
          spokenReply: {
            en: 'Thank you. Your grievance status has been sent to your WhatsApp.',
            hi: 'धन्यवाद। आपकी शिकायत की स्थिति आपके व्हाट्सएप पर भेज दी गई है।',
          },
          fireWebhook: true,
        },
        {
          digit: '9',
          label: 'Repeat Message',
          actionType: 'REPEAT',
          actionKey: 'repeat_prompt',
          spokenReply: {
            en: 'Repeating the message.',
            hi: 'संदेश दोबारा सुनाया जा रहा है।',
          },
          fireWebhook: false,
        },
      ],
    },
    officer_grievance_alert: {
      enabled: true,
      scripts: {
        en: 'Hello {{adminName}}. You have received a new {{departmentName}} grievance from {{citizenName}} at {{companyName}}. Grievance ID is {{grievanceCode}}. Press 1 to receive the WhatsApp message again. Press 2 to escalate to supervisor. Press 9 to listen again.',
        hi: 'नमस्ते {{adminName}}। {{companyName}} में आपको {{departmentName}} विभाग में {{citizenName}} से एक नई शिकायत प्राप्त हुई है। शिकायत क्रमांक {{grievanceCode}} है। व्हाट्सएप संदेश दोबारा प्राप्त करने के लिए 1 दबाएं। उच्च अधिकारी को भेजने के लिए 2 दबाएं। दोबारा सुनने के लिए 9 दबाएं।',
      },
      keypadActions: [
        {
          digit: '1',
          label: 'Acknowledge & Resend WhatsApp',
          actionType: 'WHATSAPP_DISPATCH',
          actionKey: 'acknowledge_and_resend_whatsapp',
          spokenReply: {
            en: 'Thank you. The grievance details have been sent to your WhatsApp again.',
            hi: 'धन्यवाद। शिकायत का विवरण आपके व्हाट्सएप पर दोबारा भेज दिया गया है।',
          },
          fireWebhook: true,
        },
        {
          digit: '2',
          label: 'Escalate to Senior Officer',
          actionType: 'ESCALATE',
          actionKey: 'escalate_supervisor',
          spokenReply: {
            en: 'Thank you. This grievance has been escalated to your supervisor.',
            hi: 'धन्यवाद। यह शिकायत आपके उच्च अधिकारी को भेज दी गई है।',
          },
          fireWebhook: true,
        },
        {
          digit: '9',
          label: 'Repeat Message',
          actionType: 'REPEAT',
          actionKey: 'repeat_prompt',
          spokenReply: {
            en: 'Repeating the message.',
            hi: 'संदेश दोबारा सुनाया जा रहा है।',
          },
          fireWebhook: false,
        },
      ],
    },
  };
}

const KeypadActionSchema = new Schema(
  {
    digit: { type: String, required: true, trim: true },
    label: { type: String, required: true, trim: true },
    actionType: {
      type: String,
      enum: [
        'WHATSAPP_DISPATCH',
        'EMAIL_DISPATCH',
        'SMS_DISPATCH',
        'CALLBACK_WEBHOOK',
        'ESCALATE',
        'OPT_OUT',
        'REPEAT',
      ],
      default: 'CALLBACK_WEBHOOK',
    },
    actionKey: { type: String, trim: true, default: '' },
    spokenReply: {
      en: { type: String, required: true },
      hi: { type: String, default: '' },
    },
    fireWebhook: { type: Boolean, default: true },
  },
  { _id: false }
);

const TriggerConfigSchema = new Schema(
  {
    enabled: { type: Boolean, default: true },
    scripts: {
      en: { type: String, required: true },
      hi: { type: String, default: '' },
    },
    keypadActions: { type: [KeypadActionSchema], default: [] },
  },
  { _id: false }
);

const CompanyVoiceConfigSchema: Schema = new Schema(
  {
    companyId: {
      type: Schema.Types.ObjectId,
      ref: 'Company',
      required: true,
      unique: true,
      index: true,
    },
    enabled: {
      type: Boolean,
      default: false,
    },
    voice: {
      type: String,
      default: 'Polly.Aditi',
      trim: true,
    },
    defaultLanguage: {
      type: String,
      default: 'en-IN',
      trim: true,
    },
    monthlyCallLimit: {
      type: Number,
      default: 1000,
      min: 0,
    },
    monthlyUsage: {
      monthKey: { type: String, default: '' },
      count: { type: Number, default: 0 },
    },
    triggers: {
      citizen_grievance_created: {
        type: TriggerConfigSchema,
        default: () => buildDefaultVoiceTriggers().citizen_grievance_created,
      },
      officer_grievance_alert: {
        type: TriggerConfigSchema,
        default: () => buildDefaultVoiceTriggers().officer_grievance_alert,
      },
    },
    updatedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  {
    timestamps: true,
  }
);

export function renderVoiceScriptTemplate(
  template: string,
  variables: Record<string, string | number | boolean | undefined>
): string {
  if (!template) return '';
  return template
    .replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, key: string) => {
      const value = variables[key];
      return value === undefined || value === null ? '' : String(value).trim();
    })
    .replace(/\s+/g, ' ')
    .trim();
}

export function getCurrentMonthKey(date = new Date()): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

const CompanyVoiceConfig: Model<ICompanyVoiceConfig> = mongoose.model<ICompanyVoiceConfig>(
  'CompanyVoiceConfig',
  CompanyVoiceConfigSchema
);

export default CompanyVoiceConfig;
