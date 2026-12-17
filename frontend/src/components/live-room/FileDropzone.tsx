import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import axios from 'axios';
import {
  Download,
  FileAudio,
  FileImage,
  FileText,
  FileVideo,
  LoaderCircle,
  Trash2,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient, type SharedFileRecord } from '../../types/api.types';
import { Button, buttonVariants } from '../ui/button';
import { Progress, ProgressLabel, ProgressValue } from '../ui/progress';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';

const maximumFileSizeBytes = 25 * 1024 * 1024;
const supportedDocumentExtensions = new Set([
  'pdf',
  'doc',
  'docx',
  'pptx',
]);

interface FileDropzoneProps {
  meetingId: string;
  currentUserId?: string;
  canManageFiles: boolean;
}

interface UploadSignature {
  signature: string;
  timestamp: number;
  cloudName: string;
  apiKey: string;
  folder: string;
}

interface CloudinaryUploadResponse {
  secure_url?: string;
  public_id?: string;
  bytes?: number;
  error?: { message?: string } | string;
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (axios.isAxiosError<{ error?: unknown; message?: unknown }>(error)) {
    const responseError = error.response?.data?.error;
    if (typeof responseError === 'string') {
      return responseError;
    }
    if (
      typeof responseError === 'object' &&
      responseError !== null &&
      'message' in responseError &&
      typeof responseError.message === 'string'
    ) {
      return responseError.message;
    }
    if (typeof error.response?.data?.message === 'string') {
      return error.response.data.message;
    }
  }
  return error instanceof Error ? error.message : fallback;
}

function formatBytes(bytes: number | null): string {
  if (bytes == null || bytes <= 0) return '';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.ceil(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function renderFileIcon(contentType: string | null, fileName: string) {
  const mime = (contentType ?? '').toLowerCase();
  const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
  if (mime.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext)) {
    return <FileImage className="size-4 shrink-0 text-sky-400" aria-hidden="true" />;
  }
  if (mime.startsWith('video/') || ['webm', 'mp4', 'mov'].includes(ext)) {
    return <FileVideo className="size-4 shrink-0 text-indigo-400" aria-hidden="true" />;
  }
  if (mime.startsWith('audio/') || ['mp3', 'wav', 'ogg', 'm4a'].includes(ext)) {
    return <FileAudio className="size-4 shrink-0 text-emerald-400" aria-hidden="true" />;
  }
  return <FileText className="size-4 shrink-0 text-zinc-400" aria-hidden="true" />;
}

export function FileDropzone({
  meetingId,
  currentUserId,
  canManageFiles,
}: FileDropzoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<SharedFileRecord[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [deletingFileId, setDeletingFileId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  async function loadFiles(signal?: AbortSignal): Promise<void> {
    const response = await apiClient.get<{ files: SharedFileRecord[] }>(
      `/api/files?meetingId=${encodeURIComponent(meetingId)}`,
      { signal },
    );
    setFiles(response.data.files);
  }

  useEffect(() => {
    const controller = new AbortController();
    setLoadingFiles(true);
    void loadFiles(controller.signal)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          toast.error(getErrorMessage(error, 'Could not load shared files.'));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingFiles(false);
        }
      });
    return () => controller.abort();
  }, [meetingId]);

  async function uploadFile(file: File): Promise<void> {
    const extension = file.name.split('.').pop()?.toLowerCase();
    const isSupportedType =
      (extension !== undefined && supportedDocumentExtensions.has(extension)) ||
      file.type.startsWith('image/') ||
      file.type.startsWith('audio/');
    if (!isSupportedType) {
      toast.error('Choose a PDF, Word, PowerPoint, image, or audio file.');
      return;
    }
    if (file.size === 0 || file.size > maximumFileSizeBytes) {
      toast.error('Files must be larger than 0 bytes and no larger than 25 MB.');
      return;
    }

    setUploading(true);
    setUploadProgress(0);
    try {
      const signatureResponse = await apiClient.post<UploadSignature>(
        '/api/files/sign-upload',
        { meetingId },
      );
      const signature = signatureResponse.data;
      const form = new FormData();
      form.append('file', file);
      form.append('api_key', signature.apiKey);
      form.append('timestamp', String(signature.timestamp));
      form.append('signature', signature.signature);
      form.append('folder', signature.folder);

      const uploadUrl =
        `https://api.cloudinary.com/v1_1/${encodeURIComponent(signature.cloudName)}/auto/upload`;
      const uploadResponse = await axios.post<CloudinaryUploadResponse>(uploadUrl, form, {
        onUploadProgress: (event) => {
          if (event.total) {
            setUploadProgress(Math.round((event.loaded / event.total) * 100));
          }
        },
      });
      const upload = uploadResponse.data;
      if (
        !upload.secure_url ||
        !upload.public_id ||
        typeof upload.bytes !== 'number' ||
        !Number.isSafeInteger(upload.bytes) ||
        upload.bytes < 0
      ) {
        throw new Error('Cloudinary returned incomplete upload details.');
      }

      await apiClient.post('/api/files', {
        meetingId,
        fileName: file.name,
        fileUrl: upload.secure_url,
        cloudinaryPublicId: upload.public_id,
        fileSizeBytes: upload.bytes,
        mimeType: file.type || 'application/octet-stream',
      });
      await loadFiles();
      toast.success(`${file.name} shared`);
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not share this file.'));
    } finally {
      setUploading(false);
      setUploadProgress(0);
      if (inputRef.current) {
        inputRef.current.value = '';
      }
    }
  }

  async function deleteFile(file: SharedFileRecord): Promise<void> {
    setDeletingFileId(file.id);
    try {
      await apiClient.delete(`/api/files/${encodeURIComponent(file.id)}`);
      setFiles((currentFiles) => currentFiles.filter(({ id }) => id !== file.id));
      toast.success(`${file.fileName} deleted`);
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not delete this file.'));
    } finally {
      setDeletingFileId(null);
    }
  }

  function handleInput(event: ChangeEvent<HTMLInputElement>): void {
    const file = event.target.files?.[0];
    if (file) {
      void uploadFile(file);
    }
  }

  function handleDrop(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file) {
      void uploadFile(file);
    }
  }

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-sm font-semibold tracking-tight">Shared files</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Share PDFs, slides, images, or audio with participants (max 25 MB).
        </p>
      </div>

      <input
        ref={inputRef}
        type="file"
        accept=".pdf,.doc,.docx,.pptx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation,image/*,audio/*"
        className="hidden"
        onChange={handleInput}
        disabled={uploading}
      />

      <div
        role="button"
        tabIndex={0}
        aria-label="Upload a file to share with this meeting"
        onKeyDown={(event) => {
          if ((event.key === 'Enter' || event.key === ' ') && !uploading) {
            event.preventDefault();
            inputRef.current?.click();
          }
        }}
        onClick={() => {
          if (!uploading) {
            inputRef.current?.click();
          }
        }}
        onDragEnter={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragOver={(event) => event.preventDefault()}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={`cursor-pointer rounded-xl border border-dashed p-5 text-center transition-colors ${
          dragging
            ? 'border-indigo-500 bg-indigo-500/10'
            : 'border-zinc-700/80 bg-zinc-950/40 hover:border-indigo-500/60 hover:bg-zinc-900/60'
        } ${uploading ? 'cursor-wait opacity-80' : ''}`}
      >
        <div className="mx-auto flex size-9 items-center justify-center rounded-lg bg-indigo-600/15 text-indigo-400">
          {uploading ? (
            <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
          ) : (
            <Upload className="size-4" aria-hidden="true" />
          )}
        </div>
        <p className="mt-2.5 text-xs font-medium">
          {uploading ? 'Uploading to Cloudinary…' : 'Drop a file or click to browse'}
        </p>
        {uploading && (
          <div className="mt-3 text-left">
            <Progress value={uploadProgress}>
              <ProgressLabel className="text-xs">Progress</ProgressLabel>
              <ProgressValue className="text-xs tabular-nums" />
            </Progress>
          </div>
        )}
      </div>

      <div className="space-y-2" aria-live="polite">
        {loadingFiles ? (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
            Loading shared files…
          </p>
        ) : files.length === 0 ? (
          <p className="rounded-lg border border-dashed border-zinc-800 p-4 text-center text-xs text-muted-foreground">
            No files have been shared yet.
          </p>
        ) : (
          files.map((file) => {
            const canDelete =
              canManageFiles || (currentUserId !== undefined && file.uploadedById === currentUserId);
            const sizeLabel = formatBytes(file.sizeBytes);
            return (
              <div
                key={file.id}
                className="flex min-w-0 items-center gap-3 rounded-xl border border-zinc-800 bg-zinc-950/60 px-3 py-2.5"
              >
                <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-zinc-900">
                  {renderFileIcon(file.contentType, file.fileName)}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-zinc-100">{file.fileName}</p>
                  <p className="truncate text-[11px] tabular-nums text-zinc-400">
                    {file.uploaderName ?? 'Participant'}
                    {sizeLabel ? ` · ${sizeLabel}` : ''}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <a
                          className={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}
                          href={file.fileUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          download={file.fileName}
                          aria-label={`Download ${file.fileName}`}
                        >
                          <Download className="size-3.5" aria-hidden="true" />
                        </a>
                      }
                    />
                    <TooltipContent side="top">Download</TooltipContent>
                  </Tooltip>
                  {canDelete && (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            aria-label={`Delete ${file.fileName}`}
                            disabled={deletingFileId === file.id}
                            onClick={() => void deleteFile(file)}
                            className="text-zinc-400 hover:text-rose-400"
                          >
                            {deletingFileId === file.id ? (
                              <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <Trash2 className="size-3.5" aria-hidden="true" />
                            )}
                          </Button>
                        }
                      />
                      <TooltipContent side="top">Delete</TooltipContent>
                    </Tooltip>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
