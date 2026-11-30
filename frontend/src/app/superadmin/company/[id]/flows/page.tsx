'use client';

import { useEffect, useState, useCallback, useRef } from 'react';
import { useRouter, useParams } from 'next/navigation';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  ArrowLeft,
  Plus,
  Workflow,
  Trash2,
  Edit,
  Copy,
  Search,
  Play,
  Sparkles,
  Loader2,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { chatbotFlowApi, Flow } from '@/lib/api/chatbotFlow';
import LoadingSpinner from '@/components/ui/LoadingSpinner';
import ConfirmDialog from '@/components/ui/ConfirmDialog';

function getErrorMessage(error: unknown, fallback: string): string {
  const err = error as any;
  return (
    err?.response?.data?.message ||
    err?.response?.data?.error ||
    err?.message ||
    fallback
  );
}

export default function CompanyFlowsPage() {
  const router = useRouter();
  const params = useParams();
  const companyId = params.id as string;

  const [flows, setFlows] = useState<Flow[]>([]);
  const [activeTab, setActiveTab] = useState<'your-flows' | 'templates'>('your-flows');
  const [searchTerm, setSearchTerm] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [hasDefaults, setHasDefaults] = useState<boolean>(true);
  const [generatingDefaults, setGeneratingDefaults] = useState(false);
  const [loadingAction, setLoadingAction] = useState<{
    flowId: string;
    action: 'duplicate' | 'activate' | 'delete';
  } | null>(null);
  const [navigatingKey, setNavigatingKey] = useState<string | null>(null);

  const inFlightLocksRef = useRef<Set<string>>(new Set());
  const isMountedRef = useRef(true);
  const navTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mutationEpochRef = useRef(0);
  const fetchSeqRef = useRef(0);

  const [confirmDialog, setConfirmDialog] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    confirmText?: string;
    loadingText?: string;
    variant: 'danger' | 'warning' | 'info';
    error: string | null;
    onConfirm: () => void | Promise<void>;
  }>({
    isOpen: false,
    title: '',
    message: '',
    confirmText: 'Delete',
    loadingText: 'Deleting...',
    variant: 'danger',
    error: null,
    onConfirm: () => {},
  });

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (navTimerRef.current) clearTimeout(navTimerRef.current);
    };
  }, []);

  const loadFlows = useCallback(
    async (silent = false, force = false) => {
      if (!companyId) return;
      if (!force && inFlightLocksRef.current.has('fetch-flows')) return;

      const seq = ++fetchSeqRef.current;
      const epoch = mutationEpochRef.current;
      inFlightLocksRef.current.add('fetch-flows');

      try {
        if (silent) {
          setRefreshing(true);
        } else {
          setLoading(true);
        }
        setFetchError(null);

        const [response, defaultsRes] = await Promise.all([
          chatbotFlowApi.getFlows(companyId),
          chatbotFlowApi.hasDefaults(companyId).catch(() => null),
        ]);

        if (
          !isMountedRef.current ||
          seq !== fetchSeqRef.current ||
          epoch !== mutationEpochRef.current
        ) {
          return;
        }

        if (response?.success) {
          setFlows(Array.isArray(response.data) ? response.data : []);
        } else {
          throw new Error(response?.message || 'Failed to load flows from server');
        }

        if (defaultsRes?.success) {
          setHasDefaults(Boolean(defaultsRes.hasDefaults));
        }
      } catch (error: any) {
        if (
          !isMountedRef.current ||
          seq !== fetchSeqRef.current ||
          epoch !== mutationEpochRef.current
        ) {
          return;
        }
        const msg = getErrorMessage(error, 'Failed to load flows from server');
        setFetchError(msg);
        toast.error(msg);
      } finally {
        if (seq === fetchSeqRef.current) {
          inFlightLocksRef.current.delete('fetch-flows');
          if (isMountedRef.current) {
            setLoading(false);
            setRefreshing(false);
          }
        }
      }
    },
    [companyId],
  );

  useEffect(() => {
    if (companyId) {
      loadFlows(false);
    }
  }, [companyId, loadFlows]);

  const navigateWithLock = (key: string, path: string) => {
    if (navigatingKey !== null) return;
    setNavigatingKey(key);
    if (navTimerRef.current) clearTimeout(navTimerRef.current);
    navTimerRef.current = setTimeout(() => {
      if (isMountedRef.current) setNavigatingKey(null);
    }, 5000);
    router.push(path);
  };

  const handleCreateFlow = () => {
    navigateWithLock('create', `/superadmin/company/${companyId}/chatbot-flows/create`);
  };

  const handleEditFlow = (flowId: string) => {
    if (!flowId || loadingAction?.flowId === flowId) return;
    navigateWithLock(`edit:${flowId}`, `/superadmin/company/${companyId}/chatbot-flows/${flowId}/edit`);
  };

  const handleDuplicateFlow = async (flowId: string) => {
    if (!flowId) return;
    const lockKey = `duplicate:${flowId}`;
    if (inFlightLocksRef.current.has(lockKey) || inFlightLocksRef.current.has(`delete:${flowId}`)) {
      return;
    }

    inFlightLocksRef.current.add(lockKey);
    try {
      setLoadingAction({ flowId, action: 'duplicate' });
      const response = await chatbotFlowApi.duplicateFlow(flowId);
      if (response?.success) {
        toast.success(response.message || 'Flow duplicated successfully', { duration: 2500 });
        mutationEpochRef.current += 1;
        fetchSeqRef.current += 1;
        void loadFlows(true, true);
      } else {
        toast.error(response?.message || 'Failed to duplicate flow');
      }
    } catch (error: any) {
      toast.error(getErrorMessage(error, 'Failed to duplicate flow'));
    } finally {
      inFlightLocksRef.current.delete(lockKey);
      if (isMountedRef.current) setLoadingAction(null);
    }
  };

  const handleDeleteFlow = (flow: Flow) => {
    const flowId = flow?._id;
    if (!flowId || inFlightLocksRef.current.has(`delete:${flowId}`) || confirmDialog.isOpen) {
      return;
    }

    setConfirmDialog({
      isOpen: true,
      title: 'Delete Flow',
      message: flow.flowName
        ? `Are you sure you want to permanently delete "${flow.flowName}"? This action cannot be undone.`
        : 'Are you sure you want to permanently delete this flow? This action cannot be undone.',
      confirmText: 'Delete',
      loadingText: 'Deleting...',
      variant: 'danger',
      error: null,
      onConfirm: async () => {
        const lockKey = `delete:${flowId}`;
        if (inFlightLocksRef.current.has(lockKey)) return;

        inFlightLocksRef.current.add(lockKey);
        setLoadingAction({ flowId, action: 'delete' });
        setConfirmDialog((prev) => ({ ...prev, error: null }));

        try {
          const response = await chatbotFlowApi.deleteFlow(flowId);
          if (response?.success) {
            toast.success(response.message || 'Flow deleted successfully', { duration: 2500 });
            mutationEpochRef.current += 1;
            fetchSeqRef.current += 1;
            setFlows((prev) => prev.filter((f) => String(f._id) !== String(flowId)));
            setConfirmDialog((prev) => ({ ...prev, isOpen: false, error: null }));
            void loadFlows(true, true);
          } else {
            throw new Error(response?.message || 'Failed to delete flow');
          }
        } catch (error: any) {
          if (error?.response?.status === 404) {
            mutationEpochRef.current += 1;
            fetchSeqRef.current += 1;
            setFlows((prev) => prev.filter((f) => String(f._id) !== String(flowId)));
            setConfirmDialog((prev) => ({ ...prev, isOpen: false, error: null }));
            toast.success('Flow was already deleted. List updated.', { duration: 2500 });
            void loadFlows(true, true);
          } else {
            const msg = getErrorMessage(error, 'Failed to delete flow');
            toast.error(msg);
            setConfirmDialog((prev) => ({ ...prev, error: msg }));
          }
        } finally {
          inFlightLocksRef.current.delete(lockKey);
          if (isMountedRef.current) setLoadingAction(null);
        }
      },
    });
  };

  const handleActivateFlow = async (flowId: string) => {
    if (!flowId) return;
    if (inFlightLocksRef.current.has('activate:global') || inFlightLocksRef.current.has(`delete:${flowId}`)) {
      return;
    }

    inFlightLocksRef.current.add('activate:global');
    try {
      setLoadingAction({ flowId, action: 'activate' });
      const response = await chatbotFlowApi.activateFlow(flowId);
      if (response?.success) {
        toast.success(response.message || 'Flow activated successfully', { duration: 2500 });
        mutationEpochRef.current += 1;
        fetchSeqRef.current += 1;
        setFlows((prev) => prev.map((f) => ({ ...f, isActive: String(f._id) === String(flowId) })));
        void loadFlows(true, true);
      } else {
        toast.error(response?.message || 'Failed to activate flow');
      }
    } catch (error: any) {
      toast.error(getErrorMessage(error, 'Failed to activate flow'));
    } finally {
      inFlightLocksRef.current.delete('activate:global');
      if (isMountedRef.current) setLoadingAction(null);
    }
  };

  const handleGenerateDefaults = async () => {
    if (inFlightLocksRef.current.has('generate-defaults')) return;
    inFlightLocksRef.current.add('generate-defaults');
    setGeneratingDefaults(true);

    try {
      toast.loading('Generating default flows...', { id: 'gen-defaults' });
      const response = await chatbotFlowApi.generateDefaults(companyId);
      if (response?.success) {
        toast.success(response.message || 'Default flows generated!', { id: 'gen-defaults', duration: 2500 });
        setHasDefaults(true);
        await loadFlows(true);
      } else {
        toast.error(response?.message || 'Failed to generate flows', { id: 'gen-defaults' });
      }
    } catch (error: any) {
      toast.error(getErrorMessage(error, 'Failed to generate flows'), { id: 'gen-defaults' });
    } finally {
      inFlightLocksRef.current.delete('generate-defaults');
      if (isMountedRef.current) setGeneratingDefaults(false);
    }
  };

  const filteredFlows = flows.filter((flow) => {
    const matchesSearch =
      (flow.flowName || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
      (flow.flowDescription || '').toLowerCase().includes(searchTerm.toLowerCase());
    return matchesSearch;
  });

  const yourFlows = filteredFlows;
  const templates: Flow[] = [];

  const isActionLoading = (flowId: string, action: 'duplicate' | 'activate' | 'delete') =>
    loadingAction?.flowId === flowId && loadingAction?.action === action;
  const isFlowBusy = (flowId: string) =>
    loadingAction?.flowId === flowId || navigatingKey === `edit:${flowId}`;
  const isActivatingAny = loadingAction?.action === 'activate';

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <LoadingSpinner text="Loading flows..." />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Header with Dark Slate Theme */}
      <header className="bg-slate-900 sticky top-0 z-50 shadow-2xl border-b border-slate-800">
        <div className="absolute inset-0 bg-[url('data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMjAwIiBoZWlnaHQ9IjIwMCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48ZGVmcz48cGF0dGVybiBpZD0iYSIgcGF0dGVyblVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgd2lkdGg9IjQwIiBoZWlnaHQ9IjQwIiBwYXR0ZXJuVHJhbnNmb3JtPSJyb3RhdGUoNDUpIj48cGF0aCBkPSJNLTEwIDMwaDYwdjJoLTYweiIgZmlsbD0icmdiYSgyNTUsMjU1LDI1NSwwLjA1KSIvPjwvcGF0dGVybj48L2RlZnM+PHJlY3Qgd2lkdGg9IjEwMCUiIGhlaWdodD0iMTAwJSIgZmlsbD0idXJsKCNhKSIvPjwvc3ZnPg==')] opacity-10 pointer-events-none"></div>
        <div className="relative max-w-[1600px] mx-auto px-4 lg:px-6 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-6">
              <Button
                type="button"
                variant="ghost"
                onClick={() => navigateWithLock('back', `/superadmin/company/${companyId}`)}
                disabled={navigatingKey !== null}
                className="h-10 px-4 bg-white/5 hover:bg-white/10 text-white rounded-xl border border-white/10 font-bold text-[15px] uppercase tracking-wider"
              >
                <ArrowLeft className="w-4 h-4 mr-2" />
                Return
              </Button>

              <div className="h-10 w-px bg-slate-800 hidden md:block"></div>

              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-white/10 rounded-xl flex items-center justify-center backdrop-blur-md border border-white/20 shadow-inner">
                  <Workflow className="w-5 h-5 text-indigo-400" />
                </div>
                <div>
                  <h1 className="text-lg font-bold text-white tracking-tight leading-none uppercase">Interactive Flows</h1>
                  <p className="text-[14px] text-slate-400 font-bold uppercase tracking-[0.2em] mt-1.5 flex items-center gap-2">
                    <span className="h-1 w-1 bg-indigo-500 rounded-full animate-pulse"></span>
                    Orchestration &amp; Logic Registry
                  </p>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => loadFlows(true)}
                disabled={refreshing}
                aria-label="Refresh flows"
                className="h-10 w-10 p-0 bg-white/5 hover:bg-white/10 text-white rounded-xl border border-white/10"
              >
                <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
              </Button>
              <Button
                type="button"
                onClick={handleCreateFlow}
                disabled={navigatingKey !== null}
                className="h-10 px-6 bg-white hover:bg-white/90 text-slate-900 rounded-xl shadow-lg shadow-white/5 font-bold text-[15px] uppercase tracking-wider border-0 disabled:opacity-70"
              >
                {navigatingKey === 'create' ? (
                  <>
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                    Opening...
                  </>
                ) : (
                  <>
                    <Plus className="w-4 h-4 mr-2" />
                    Initialize Flow
                  </>
                )}
              </Button>
            </div>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {fetchError && (
          <div
            role="alert"
            className="mb-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700"
          >
            <div className="flex items-center gap-2 font-medium">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
              <span>{fetchError}</span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => loadFlows(true)}
              disabled={refreshing}
              className="h-7 border-rose-200 bg-white text-rose-700 hover:bg-rose-100"
            >
              {refreshing ? 'Retrying...' : 'Retry'}
            </Button>
          </div>
        )}

        {/* Default Flows Banner */}
        {!hasDefaults && (
          <Card className="mb-8 border-2 border-dashed border-purple-200 bg-purple-50/50 rounded-2xl overflow-hidden">
            <CardContent className="p-6">
              <div className="flex flex-col md:flex-row items-center justify-between gap-6">
                <div className="flex items-center gap-4 text-center md:text-left">
                  <div className="w-12 h-12 bg-purple-100 rounded-2xl flex items-center justify-center flex-shrink-0">
                    <Sparkles className="w-6 h-6 text-purple-600" />
                  </div>
                  <div>
                    <h3 className="text-lg font-bold text-purple-900">Generate default flows</h3>
                    <p className="text-purple-700/80">Get started quickly with pre-built flows for Grievance, Appointment, and Tracking.</p>
                  </div>
                </div>
                <Button
                  type="button"
                  onClick={handleGenerateDefaults}
                  disabled={generatingDefaults}
                  className="bg-purple-600 hover:bg-purple-700 text-white shadow-lg shadow-purple-200 px-8 rounded-xl h-12 whitespace-nowrap disabled:opacity-70"
                >
                  {generatingDefaults ? (
                    <>
                      <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                      Generating...
                    </>
                  ) : (
                    <>
                      <Plus className="w-4 h-4 mr-2" />
                      Generate Default Flows
                    </>
                  )}
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Search Bar */}
        <div className="mb-6">
          <div className="relative">
            <Search className="absolute left-4 top-1/2 transform -translate-y-1/2 text-gray-400 w-5 h-5" />
            <input
              type="text"
              placeholder="Search by flow name..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-12 pr-4 py-3 text-sm border border-gray-200 rounded-2xl focus:ring-2 focus:ring-purple-500 focus:border-transparent shadow-sm"
            />
          </div>
        </div>

        {/* Tabs */}
        <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as any)} className="space-y-6">
          <TabsList className="inline-flex h-12 items-center justify-center rounded-2xl bg-white/80 backdrop-blur-sm p-1.5 shadow-lg border border-slate-200/50 gap-1">
            <TabsTrigger
              value="your-flows"
              className="px-6 py-2.5 rounded-xl text-sm font-medium transition-all duration-200 data-[state=active]:bg-gradient-to-r data-[state=active]:from-purple-500 data-[state=active]:to-indigo-500 data-[state=active]:text-white data-[state=active]:shadow-lg data-[state=inactive]:text-slate-600 data-[state=inactive]:hover:bg-slate-100"
            >
              Your Flows ({yourFlows.length})
            </TabsTrigger>
            <TabsTrigger
              value="templates"
              className="px-6 py-2.5 rounded-xl text-sm font-medium transition-all duration-200 data-[state=active]:bg-gradient-to-r data-[state=active]:from-purple-500 data-[state=active]:to-indigo-500 data-[state=active]:text-white data-[state=active]:shadow-lg data-[state=inactive]:text-slate-600 data-[state=inactive]:hover:bg-slate-100"
            >
              Templates ({templates.length})
            </TabsTrigger>
          </TabsList>

          {/* Your Flows Tab */}
          <TabsContent value="your-flows" className="space-y-4">
            {yourFlows.length === 0 ? (
              <Card className="rounded-2xl border-0 shadow-xl">
                <CardContent className="flex flex-col items-center justify-center py-16">
                  <Workflow className="w-16 h-16 text-gray-300 mb-4" />
                  <h3 className="text-xl font-semibold text-gray-700 mb-2">No Flows Yet</h3>
                  <p className="text-gray-500 mb-6">Create your first chatbot flow to get started</p>
                  <Button
                    type="button"
                    onClick={handleCreateFlow}
                    disabled={navigatingKey !== null}
                    className="bg-purple-600 hover:bg-purple-700 rounded-xl disabled:opacity-70"
                  >
                    {navigatingKey === 'create' ? (
                      <>
                        <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                        Opening...
                      </>
                    ) : (
                      <>
                        <Plus className="w-4 h-4 mr-2" />
                        Create Flow
                      </>
                    )}
                  </Button>
                </CardContent>
              </Card>
            ) : (
              <div className="grid grid-cols-1 gap-6">
                {yourFlows.map((flow) => {
                  const busy = isFlowBusy(flow._id);
                  return (
                    <Card key={flow._id} className="rounded-2xl shadow-xl overflow-hidden hover:shadow-2xl transition-all border border-slate-100">
                      <div className="p-6 md:p-8">
                        <div className="flex flex-col md:flex-row justify-between gap-6">
                          <div className="flex items-start gap-4">
                            <div className="w-12 h-12 bg-purple-100 rounded-2xl flex items-center justify-center flex-shrink-0">
                              <Workflow className="w-6 h-6 text-purple-600" />
                            </div>
                            <div>
                              <div className="flex items-center gap-2 mb-1">
                                <h3 className="text-xl font-bold text-gray-900">{flow.flowName}</h3>
                                <span className="px-2 py-0.5 bg-slate-100 text-slate-500 text-[14px] font-bold rounded uppercase">v{flow.version}</span>
                              </div>
                              <p className="text-gray-500 line-clamp-2 mb-4">{flow.flowDescription || 'No description'}</p>

                              <div className="flex flex-wrap items-center gap-4 text-sm text-gray-500">
                                <div className="flex items-center gap-1.5">
                                  <span className="w-1.5 h-1.5 bg-purple-400 rounded-full"></span>
                                  <b>{flow.steps?.length || 0}</b> steps
                                </div>
                                <div className="flex items-center gap-1.5">
                                  <span className="w-1.5 h-1.5 bg-blue-400 rounded-full"></span>
                                  Type: <b>{flow.flowType}</b>
                                </div>
                                <div className="flex items-center gap-1.5">
                                  <span className="w-1.5 h-1.5 bg-indigo-400 rounded-full"></span>
                                  Created: <b>{new Date(flow.createdAt).toLocaleDateString()}</b>
                                </div>
                              </div>
                            </div>
                          </div>

                          <div className="flex flex-row md:flex-col justify-end gap-2 shrink-0">
                            <div className="flex gap-2">
                              <Button
                                type="button"
                                size="icon"
                                variant="outline"
                                onClick={() => handleEditFlow(flow._id)}
                                disabled={busy || navigatingKey !== null}
                                className="rounded-xl border-purple-100 hover:bg-purple-50 hover:text-purple-600 transition-colors h-11 w-11 disabled:opacity-50"
                                title="Edit Flow"
                              >
                                {navigatingKey === `edit:${flow._id}` ? (
                                  <Loader2 className="w-4 h-4 animate-spin text-purple-600" />
                                ) : (
                                  <Edit className="w-4 h-4" />
                                )}
                              </Button>
                              <Button
                                type="button"
                                size="icon"
                                variant="outline"
                                onClick={() => handleDuplicateFlow(flow._id)}
                                disabled={busy}
                                className="rounded-xl border-slate-200 hover:bg-slate-50 transition-colors h-11 w-11 disabled:opacity-50"
                                title="Duplicate"
                              >
                                {isActionLoading(flow._id, 'duplicate') ? (
                                  <Loader2 className="w-4 h-4 animate-spin text-slate-600" />
                                ) : (
                                  <Copy className="w-4 h-4 text-slate-500" />
                                )}
                              </Button>
                              <Button
                                type="button"
                                size="icon"
                                variant="outline"
                                onClick={() => handleActivateFlow(flow._id)}
                                disabled={busy || flow.isActive || isActivatingAny}
                                className={`rounded-xl border-slate-200 hover:bg-slate-50 transition-colors h-11 w-11 disabled:opacity-60 ${flow.isActive ? 'bg-green-50 border-green-200 text-green-600 hover:bg-green-100' : ''}`}
                                title={flow.isActive ? 'Flow is Active' : 'Activate Flow'}
                              >
                                {isActionLoading(flow._id, 'activate') ? (
                                  <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
                                ) : (
                                  <Play className="w-4 h-4" />
                                )}
                              </Button>
                              <Button
                                type="button"
                                size="icon"
                                variant="destructive"
                                onClick={() => handleDeleteFlow(flow)}
                                disabled={busy}
                                className="rounded-xl bg-red-50 text-red-600 hover:bg-red-600 hover:text-white border-0 transition-all h-11 w-11 shadow-sm disabled:opacity-50"
                                title="Delete Permanently"
                              >
                                {isActionLoading(flow._id, 'delete') ? (
                                  <Loader2 className="w-4 h-4 animate-spin" />
                                ) : (
                                  <Trash2 className="w-4 h-4" />
                                )}
                              </Button>
                            </div>
                          </div>
                        </div>

                        <div className="mt-8 pt-6 border-t border-slate-50 flex items-center justify-between">
                          <div className="flex items-center gap-2 text-sm text-slate-600">
                            <b>Triggers:</b>
                            <div className="flex gap-1.5">
                              {flow.triggers?.map((t: any, i: number) => (
                                <span key={i} className="px-2 py-0.5 bg-slate-100 rounded text-xs font-medium">{t.triggerValue}</span>
                              ))}
                            </div>
                          </div>
                          <Button
                            type="button"
                            variant={flow.isActive ? 'default' : 'secondary'}
                            disabled={flow.isActive || busy || isActivatingAny}
                            onClick={() => handleActivateFlow(flow._id)}
                            className={`rounded-xl h-10 px-6 font-semibold shadow-sm disabled:opacity-70 ${flow.isActive ? 'bg-indigo-600' : ''}`}
                          >
                            {isActionLoading(flow._id, 'activate') ? (
                              <>
                                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                                Activating...
                              </>
                            ) : flow.isActive ? (
                              'Active on WhatsApp'
                            ) : (
                              'Assign to WhatsApp'
                            )}
                          </Button>
                        </div>
                      </div>
                    </Card>
                  );
                })}
              </div>
            )}
          </TabsContent>

          {/* Templates Tab */}
          <TabsContent value="templates" className="space-y-4">
            <Card className="rounded-2xl border-0 shadow-xl">
              <CardContent className="flex flex-col items-center justify-center py-16">
                <Workflow className="w-16 h-16 text-gray-300 mb-4" />
                <h3 className="text-xl font-semibold text-gray-700 mb-2">Templates Coming Soon</h3>
                <p className="text-gray-500 mb-6">Pre-built chatbot structures to help you get started even faster.</p>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </main>

      <ConfirmDialog
        isOpen={confirmDialog.isOpen}
        onCancel={() => {
          if (loadingAction?.action === 'delete') return;
          setConfirmDialog((prev) => ({ ...prev, isOpen: false, error: null }));
        }}
        onConfirm={confirmDialog.onConfirm}
        title={confirmDialog.title}
        message={confirmDialog.message}
        confirmText={confirmDialog.confirmText}
        loadingText={confirmDialog.loadingText}
        error={confirmDialog.error}
        isLoading={loadingAction?.action === 'delete'}
        variant={confirmDialog.variant}
      />
    </div>
  );
}
