import React, { useState, useRef } from 'react';
import {
  Image as ImageIcon,
  Search,
  Play,
  Pause,
  CheckCircle2,
  AlertTriangle,
  Trash2,
  RotateCcw,
  Loader2,
} from 'lucide-react';
import {
  analyzeLegacyCatalogImages,
  cleanupVerifiedLegacyBase64,
  loadMigrationCheckpoint,
  resetMigrationCheckpoint,
  runLegacyImageMigrationBatch,
  LegacyImageCatalogStats,
  MigrationCheckpoint,
} from '../services/imageMigrationService';
import { formatBytesCompact } from '../utils/imageProcessor';
import { useAuth } from '../hooks/useAuth';

export const ImageMigrationPanel: React.FC = () => {
  const { companyId, isAdmin } = useAuth();
  const [stats, setStats] = useState<LegacyImageCatalogStats | null>(null);
  const [scannedCount, setScannedCount] = useState(0);
  const [isAnalyzing, setIsAnalyzing] = useState(false);

  const [checkpoint, setCheckpoint] = useState<MigrationCheckpoint | null>(() =>
    companyId ? loadMigrationCheckpoint(companyId) : null
  );
  const [isMigrating, setIsMigrating] = useState(false);
  const [isCleaningBase64, setIsCleaningBase64] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const stopFlagRef = useRef(false);

  if (!isAdmin) return null;

  const appendLog = (line: string) => {
    setLogs((prev) => [line, ...prev].slice(0, 30));
  };

  const handleAnalyze = async () => {
    try {
      setIsAnalyzing(true);
      setStatusMessage(null);
      setScannedCount(0);
      const res = await analyzeLegacyCatalogImages((count) => setScannedCount(count));
      setStats(res);
      if (companyId) {
        setCheckpoint(loadMigrationCheckpoint(companyId));
      }
    } catch (err: any) {
      setStatusMessage(err?.message || 'Erro ao analisar imagens do catálogo.');
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleRunBatch = async () => {
    if (!companyId) return;
    stopFlagRef.current = false;
    setIsMigrating(true);
    setStatusMessage(null);

    try {
      const result = await runLegacyImageMigrationBatch({
        companyId,
        batchSize: 15,
        shouldStop: () => stopFlagRef.current,
        onItemProcessed: (item) => {
          if (item.status === 'migrated') {
            appendLog(
              `OK: ${item.productName} • ${formatBytesCompact(item.originalBytes || 0)} -> Mini ${formatBytesCompact(item.thumbBytes || 0)} / Principal ${formatBytesCompact(item.principalBytes || 0)}`
            );
          } else if (item.status === 'error') {
            appendLog(`ERRO (${item.productName}): ${item.error}`);
          }
        },
      });

      setCheckpoint(result.checkpoint);
      setStatusMessage(
        result.processedInRun > 0
          ? `Lote concluído: ${result.processedInRun} imagem(ns) migrada(s) e verificada(s), ${result.errorsInRun} erro(s).`
          : 'Nenhuma imagem Base64 pendente encontrada a partir do ponto atual.'
      );
      await handleAnalyze();
    } catch (err: any) {
      setStatusMessage(err?.message || 'Erro durante a migração em lote.');
    } finally {
      setIsMigrating(false);
    }
  };

  const handlePause = () => {
    stopFlagRef.current = true;
  };

  const handleCleanupVerified = async () => {
    try {
      setIsCleaningBase64(true);
      setStatusMessage(null);
      const res = await cleanupVerifiedLegacyBase64({
        onProgress: (cleaned, skipped) => {
          setStatusMessage(`Verificando e limpando Base64 legado: ${cleaned} limpo(s), ${skipped} mantido(s)...`);
        },
      });
      setStatusMessage(
        `Limpeza concluída com segurança: ${res.cleaned} registro(s) tiveram o Base64 antigo removido do produto após verificação na coleção de imagens (${res.skipped} preservado(s)).`
      );
      await handleAnalyze();
    } catch (err: any) {
      setStatusMessage(err?.message || 'Erro ao limpar Base64 legado.');
    } finally {
      setIsCleaningBase64(false);
    }
  };

  const handleResetCheckpoint = () => {
    if (!companyId) return;
    resetMigrationCheckpoint(companyId);
    setCheckpoint(loadMigrationCheckpoint(companyId));
    setStatusMessage('Checkpoint de retomada reiniciado.');
  };

  return (
    <div className="p-4 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl space-y-3">
      <div className="flex items-start gap-2.5">
        <div className="p-2 bg-blue-100 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 rounded-lg shrink-0 mt-0.5">
          <ImageIcon className="w-4 h-4" />
        </div>
        <div className="flex-1 min-w-0">
          <h4 className="font-bold text-slate-900 dark:text-slate-100 text-xs sm:text-sm">
            Otimização e Migração de Imagens (Coleção Separada WebP)
          </h4>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
            Analisa produtos com fotos antigas em Base64 dentro do cadastro, gera versões WebP (100x100 e 400x400), move para uma coleção separada de imagens no Firestore (sem precisar do plano Blaze) e verifica cada foto antes de permitir a remoção do Base64 antigo.
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          id="btn-analyze-legacy-images"
          onClick={handleAnalyze}
          disabled={isAnalyzing || isMigrating || isCleaningBase64}
          className="px-3 py-2 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          {isAnalyzing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
          <span>{isAnalyzing ? `Analisando (${scannedCount})...` : 'Analisar Catálogo'}</span>
        </button>

        {!isMigrating ? (
          <button
            type="button"
            id="btn-start-image-migration"
            onClick={handleRunBatch}
            disabled={isAnalyzing || isCleaningBase64 || (stats !== null && stats.pendingMigrationCount === 0)}
            className="px-3 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5" />
            <span>
              {checkpoint?.lastDocId ? 'Retomar Migração (Lote de 15)' : 'Migrar Próximo Lote (15)'}
            </span>
          </button>
        ) : (
          <button
            type="button"
            onClick={handlePause}
            className="px-3 py-2 bg-amber-500 hover:bg-amber-600 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <Pause className="w-3.5 h-3.5" />
            <span>Pausar após item atual</span>
          </button>
        )}

        {stats && stats.migratedWithBackupCount > 0 && (
          <button
            type="button"
            id="btn-cleanup-verified-base64"
            onClick={handleCleanupVerified}
            disabled={isMigrating || isCleaningBase64}
            className="px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {isCleaningBase64 ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
            <span>Limpar Base64 Já Verificado ({stats.migratedWithBackupCount})</span>
          </button>
        )}

        {checkpoint?.lastDocId && !isMigrating && (
          <button
            type="button"
            onClick={handleResetCheckpoint}
            className="px-2.5 py-2 bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer"
            title="Reiniciar cursor de varredura"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reiniciar</span>
          </button>
        )}
      </div>

      {stats && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
          <div className="p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-700">
            <span className="text-[11px] text-slate-500 dark:text-slate-400 block">Pendentes Base64</span>
            <strong className="text-sm font-black text-amber-600 dark:text-amber-400">{stats.pendingMigrationCount}</strong>
          </div>
          <div className="p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-700">
            <span className="text-[11px] text-slate-500 dark:text-slate-400 block">Verificadas c/ Backup</span>
            <strong className="text-sm font-black text-blue-600 dark:text-blue-400">{stats.migratedWithBackupCount}</strong>
          </div>
          <div className="p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-700">
            <span className="text-[11px] text-slate-500 dark:text-slate-400 block">100% Otimizadas</span>
            <strong className="text-sm font-black text-emerald-600 dark:text-emerald-400">{stats.storageOptimizedCount}</strong>
          </div>
          <div className="p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-700">
            <span className="text-[11px] text-slate-500 dark:text-slate-400 block">Peso Base64 no Banco</span>
            <strong className="text-sm font-black text-slate-800 dark:text-slate-100">
              {formatBytesCompact(stats.estimatedBase64Bytes)}
            </strong>
          </div>
        </div>
      )}

      {checkpoint && checkpoint.processedIds.length > 0 && (
        <div className="text-[11px] text-slate-600 dark:text-slate-400 flex items-center gap-2 flex-wrap">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          <span>
            Acumulado migrado: <strong>{checkpoint.processedIds.length}</strong> • Original:{' '}
            <strong>{formatBytesCompact(checkpoint.totalOriginalBytes)}</strong> → Miniaturas:{' '}
            <strong>{formatBytesCompact(checkpoint.totalThumbBytes)}</strong> / Principais:{' '}
            <strong>{formatBytesCompact(checkpoint.totalPrincipalBytes)}</strong>
          </span>
        </div>
      )}

      {statusMessage && (
        <div className="p-2.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-xs text-slate-700 dark:text-slate-200 font-medium flex items-center gap-2">
          <AlertTriangle className="w-3.5 h-3.5 text-blue-600 shrink-0" />
          <span>{statusMessage}</span>
        </div>
      )}

      {logs.length > 0 && (
        <div className="max-h-36 overflow-y-auto bg-slate-900 text-slate-200 rounded-lg p-2.5 font-mono text-[11px] space-y-1">
          {logs.map((entry, idx) => (
            <div key={idx} className="truncate">
              {entry}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
