'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { PatientDocument } from '@/lib/types';
import type { PatientDocumentAnnotation } from '@/lib/types/document-annotation';
import { fetchAnnotationsBatchForPatient } from '@/lib/document-annotations-batch-client';
import { Upload, File, Download, Trash2, X, Tag, Plus, Package, FileQuestion } from 'lucide-react';
import { formatDateForDisplay } from '@/lib/dateUtils';
import { useToast } from '@/contexts/ToastContext';
import { DocumentCard } from './DocumentCard';
import { LightboxModal } from './LightboxModal';
import { DocumentRequestSendWizard } from './DocumentRequestSendWizard';
import { NeakRequest } from './NeakRequest';
import { tagStringIsPortraitTag } from '@/lib/patient-portrait-tag';

interface PatientDocumentsProps {
  episodeId?:string|null;
  clinicalReviewId?:string|null;
  patientId: string | null;
  patientName?: string | null;
  isViewOnly?: boolean;
  canUpload?: boolean;
  canDelete?: boolean;
  onSavePatientBeforeUpload?: () => Promise<string | null>; // Returns patientId or null
  isPatientDirty?: boolean;
  onChanged?: () => void;
  /** Üzenet kontextus-linkből: dokumentum előnézet megnyitása. */
  highlightDocumentId?: string | null;
}

export function PatientDocuments({ 
  episodeId=null,clinicalReviewId=null,
  patientId, 
  patientName = null,
  isViewOnly = false, 
  canUpload = false, 
  canDelete = false,
  onSavePatientBeforeUpload,
  isPatientDirty = false,
  onChanged,
  highlightDocumentId = null,
}: PatientDocumentsProps) {
  const { showToast, confirm: confirmDialog } = useToast();
  const [documents, setDocuments] = useState<PatientDocument[]>([]);
  const [loading, setLoading] = useState(!!patientId);
  const [loadError, setLoadError] = useState(false);
  const [uploadFailed, setUploadFailed] = useState(false);
  const [documentAttempt, setDocumentAttempt] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [showUploadForm, setShowUploadForm] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [newTag, setNewTag] = useState('');
  const [availableTags, setAvailableTags] = useState<string[]>([]);
  const [filteredTags, setFilteredTags] = useState<string[]>([]);
  const [showTagSuggestions, setShowTagSuggestions] = useState(false);
  const [selectedTagIndex, setSelectedTagIndex] = useState(-1);
  const tagInputRef = useRef<HTMLInputElement>(null);
  const tagSuggestionsRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragCounterRef = useRef(0);
  const [isDragging, setIsDragging] = useState(false);
  const [fileAccept, setFileAccept] = useState<string | undefined>(undefined);
  const [neakOpen, setNeakOpen] = useState(false);
  const packageEnabled = process.env.NEXT_PUBLIC_ENABLE_NEAK_EXPORT === 'true';
  const [previewDocument, setPreviewDocument] = useState<PatientDocument | null>(null);
  const [showRequestWizard, setShowRequestWizard] = useState(false);
  const [annotationByDocId, setAnnotationByDocId] = useState<Record<
    string,
    PatientDocumentAnnotation[]
  > | null>(null);

  useEffect(() => {
    setNeakOpen(new URLSearchParams(location.search).get('neak') === '1');
  }, [patientId, episodeId, clinicalReviewId]);

  useEffect(() => {
    setDocuments([]);
    setPreviewDocument(null);
    setShowUploadForm(false);
    setSelectedFiles([]);
    setDescription('');
    setTags([]);
    setNewTag('');
    setUploadFailed(false);
    setLoadError(false);
    loadAvailableTags();
  }, [patientId]);

  useEffect(() => {
    if (!highlightDocumentId || documents.length === 0) return;
    const doc = documents.find((d) => d.id === highlightDocumentId);
    if (doc) {
      setPreviewDocument(doc);
      document.getElementById('section-adminisztracio')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [highlightDocumentId, documents]);

  const loadAvailableTags = async () => {
    try {
      const response = await fetch('/api/patients/documents/tags');
      if (response.ok) {
        const data = await response.json();
        setAvailableTags(data.tags || []);
      } else {
        console.error('Failed to load tags:', response.status, response.statusText);
      }
    } catch (error) {
      console.error('Error loading available tags:', error);
    }
  };

  // Update file accept attribute based on tags
  useEffect(() => {
    const hasOPTag = tags.some(tag => 
      tag.toLowerCase() === 'op' || 
      tag.toLowerCase() === 'orthopantomogram'
    );
    const needsImageOnly =
      hasOPTag ||
      tags.some((tag) => tag.toLowerCase() === 'foto') ||
      tags.some((tag) => tagStringIsPortraitTag(tag));
    setFileAccept(needsImageOnly ? 'image/*' : undefined);
    
    // Also update the input element's accept attribute if ref is available
    if (fileInputRef.current) {
      if (needsImageOnly) {
        fileInputRef.current.setAttribute('accept', 'image/*');
      } else {
        fileInputRef.current.removeAttribute('accept');
      }
    }
  }, [tags]);

  // Filter tags based on input
  useEffect(() => {
    if (newTag.trim() === '') {
      setFilteredTags([]);
      setShowTagSuggestions(false);
      return;
    }

    // Only filter if we have tags loaded
    if (availableTags.length === 0) {
      setFilteredTags([]);
      setShowTagSuggestions(false);
      return;
    }

    const term = newTag.toLowerCase();
    const filtered = availableTags
      .filter(tag => 
        tag && 
        typeof tag === 'string' &&
        tag.toLowerCase().includes(term) && 
        !tags.includes(tag) // Don't show already added tags
      )
      .slice(0, 10); // Maximum 10 suggestions

    setFilteredTags(filtered);
    setShowTagSuggestions(filtered.length > 0);
    setSelectedTagIndex(-1);
  }, [newTag, availableTags, tags]);

  // Retrying the list must not reset the upload draft. A response for the
  // previous patient must never replace the active patient's documents.
  useEffect(() => {
    if (!patientId) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setLoadError(false);
    fetch(`/api/patients/${patientId}/documents`, { signal })
      .then(async response => {
        if (!response.ok) throw new Error('Failed to load documents');
        const data = await response.json();
        if (!Array.isArray(data.documents)) throw new Error('Invalid document list');
        if (!signal.aborted) setDocuments(data.documents);
      })
      .catch(() => { if (!signal.aborted) setLoadError(true); })
      .finally(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [patientId, documentAttempt]);

  function chooseUpload() {
    if (uploading) return;
    setShowUploadForm(true);
    fileInputRef.current?.click();
    requestAnimationFrame(() => fileInputRef.current?.nextElementSibling?.scrollIntoView({ block: 'center' }));
  }

  const loadAnnotationBatch = useCallback(async () => {
    if (!patientId) return;
    const imageIds = documents
      .filter((d) => d.mimeType?.startsWith('image/'))
      .map((d) => d.id)
      .filter((id): id is string => Boolean(id));
    if (imageIds.length === 0) {
      setAnnotationByDocId({});
      return;
    }
    try {
      const merged = await fetchAnnotationsBatchForPatient(patientId, imageIds);
      setAnnotationByDocId(merged);
    } catch {
      setAnnotationByDocId({});
    }
  }, [patientId, documents]);

  useEffect(() => {
    if (!patientId) {
      setAnnotationByDocId(null);
      return;
    }
    void loadAnnotationBatch();
  }, [patientId, loadAnnotationBatch]);

  const handleFileSelect = (files: FileList | File[]) => {
    const fileArray = Array.from(files);
    if (fileArray.length === 0) return;

    // Check if OP tag is selected and validate all files are images
    const hasOPTag = tags.some(tag => 
      tag.toLowerCase() === 'op' || 
      tag.toLowerCase() === 'orthopantomogram'
    );
    
    if (hasOPTag) {
      const invalidFiles = fileArray.filter(file => !file.type.startsWith('image/'));
      if (invalidFiles.length > 0) {
        showToast('OP tag-gel csak képfájlok tölthetők fel. Kérjük, válasszon ki képfájlokat vagy távolítsa el az OP tag-et.', 'error');
        return;
      }
    }

    // Check if foto tag is selected and validate all files are images
    const hasFotoTag = tags.some(tag => 
      tag.toLowerCase() === 'foto'
    );
    
    if (hasFotoTag) {
      const invalidFiles = fileArray.filter(file => !file.type.startsWith('image/'));
      if (invalidFiles.length > 0) {
        showToast('Foto tag-gel csak képfájlok tölthetők fel. Kérjük, válasszon ki képfájlokat vagy távolítsa el a foto tag-et.', 'error');
        return;
      }
    }

    const hasPortraitTag = tags.some((tag) => tagStringIsPortraitTag(tag));
    if (hasPortraitTag) {
      const invalidFiles = fileArray.filter((file) => !file.type.startsWith('image/'));
      if (invalidFiles.length > 0) {
        showToast(
          'Portré / önarckép címkével csak képfájlok tölthetők fel. Kérjük, válasszon képet, vagy távolítsa el a címkét.',
          'error'
        );
        return;
      }
    }
    
    if (uploading) return;
    setUploadFailed(false);
    setSelectedFiles(fileArray);
    setShowUploadForm(true);
  };

  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current++;
    if (e.dataTransfer.items && e.dataTransfer.items.length > 0) {
      setIsDragging(true);
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current--;
    if (dragCounterRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    dragCounterRef.current = 0;

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleFileSelect(e.dataTransfer.files);
    }
  };

  const handleUpload = async () => {
    if (uploading || selectedFiles.length === 0) return;

    // Validate: OP tag can only be used with image files
    const hasOPTag = tags.some(tag => 
      tag.toLowerCase() === 'op' || 
      tag.toLowerCase() === 'orthopantomogram'
    );
    
    if (hasOPTag) {
      const invalidFiles = selectedFiles.filter(file => !file.type.startsWith('image/'));
      if (invalidFiles.length > 0) {
        showToast('OP tag-gel csak képfájlok tölthetők fel. Kérjük, válasszon ki képfájlokat vagy távolítsa el az OP tag-et.', 'error');
        return;
      }
    }

    // Validate: foto tag can only be used with image files
    const hasFotoTag = tags.some(tag => 
      tag.toLowerCase() === 'foto'
    );
    
    if (hasFotoTag) {
      const invalidFiles = selectedFiles.filter(file => !file.type.startsWith('image/'));
      if (invalidFiles.length > 0) {
        showToast('Foto tag-gel csak képfájlok tölthetők fel. Kérjük, válasszon ki képfájlokat vagy távolítsa el a foto tag-et.', 'error');
        return;
      }
    }

    const hasPortraitTag = tags.some((tag) => tagStringIsPortraitTag(tag));
    if (hasPortraitTag) {
      const invalidFiles = selectedFiles.filter((file) => !file.type.startsWith('image/'));
      if (invalidFiles.length > 0) {
        showToast(
          'Portré / önarckép címkével csak képfájlok tölthetők fel. Kérjük, válasszon képet, vagy távolítsa el a címkét.',
          'error'
        );
        return;
      }
    }

    setUploading(true);
    try {
      // Check if patient needs to be saved first
      let currentPatientId = patientId;
      if ((!currentPatientId || isPatientDirty) && onSavePatientBeforeUpload) {
        try {
          const savedPatientId = await onSavePatientBeforeUpload();
          if (!savedPatientId) {
            showToast('A beteg mentése szükséges a dokumentum feltöltéséhez. Kérjük, mentse el először a beteg adatait.', 'error');
            return;
          }
          currentPatientId = savedPatientId;
        } catch (error: any) {
          console.error('Error saving patient before upload:', error);
          const errorMessage = error instanceof Error ? error.message : 'Hiba történt a beteg mentésekor';
          showToast(`Hiba a beteg mentésekor: ${errorMessage}. A dokumentum feltöltése megszakadt.`, 'error');
          return;
        }
      }

      if (!currentPatientId) {
        showToast('Hiba: A beteg ID nem elérhető. Kérjük, mentse el először a beteg adatait.', 'error');
        return;
      }

      setUploadProgress(0);

      const uploadedDocuments: PatientDocument[] = [];
      const failedFiles: File[] = [];

      // Upload each file with the same tags and description
      for (let i = 0; i < selectedFiles.length; i++) {
        const file = selectedFiles[i];
        try {
          const formData = new FormData();
          formData.append('file', file);
          if (description.trim()) {
            formData.append('description', description.trim());
          }
          // Always send tags, even if empty array
          formData.append('tags', JSON.stringify(tags));

          const response = await fetch(`/api/patients/${currentPatientId}/documents`, {
            method: 'POST',
            body: formData,
          });

          if (!response.ok) {
            const errorData = await response.json();
            throw new Error(errorData.error || 'Upload failed');
          }

          const data = await response.json();
          uploadedDocuments.push(data.document);
        } catch {
          failedFiles.push(file);
        } finally {
          setUploadProgress(Math.round(((i + 1) / selectedFiles.length) * 100));
        }
      }

      if (uploadedDocuments.length > 0) {
        setDocuments(previous => [...uploadedDocuments, ...previous]);
        onChanged?.();
        void loadAvailableTags();
      }

      if (fileInputRef.current) fileInputRef.current.value = '';
      setUploadFailed(failedFiles.length > 0);
      if (failedFiles.length) {
        setSelectedFiles(failedFiles);
        showToast(`${uploadedDocuments.length} fájl feltöltve, ${failedFiles.length} sikertelen. Próbálja újra.`, 'error');
        return;
      }

      showToast(`${uploadedDocuments.length} fájl sikeresen feltöltve`, 'success');
      // Reset form
      setSelectedFiles([]);
      setDescription('');
      setTags([]);
      setNewTag('');
      setShowUploadForm(false);
    } catch (error) {
      console.error('Error uploading documents:', error);
      showToast(error instanceof Error ? error.message : 'Hiba történt a feltöltés során', 'error');
    } finally {
      setUploading(false);
      setUploadProgress(0);
    }
  };

  const handleDownload = async (doc: PatientDocument) => {
    if (!patientId) return;

    try {
      const response = await fetch(`/api/patients/${patientId}/documents/${doc.id}`);
      if (!response.ok) {
        throw new Error('Download failed');
      }

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = doc.filename;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (error) {
      console.error('Error downloading document:', error);
      showToast('Hiba történt a letöltés során', 'error');
    }
  };

  const handleDelete = async (doc: PatientDocument) => {
    if (!patientId) return;

    const confirmed = await confirmDialog(
      `Biztosan törölni szeretné a "${doc.filename}" dokumentumot?`,
      {
        title: 'Dokumentum törlése',
        confirmText: 'Törlés',
        cancelText: 'Mégse',
        type: 'danger'
      }
    );

    if (!confirmed) {
      return;
    }

    try {
      const response = await fetch(`/api/patients/${patientId}/documents/${doc.id}`, {
        method: 'DELETE',
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({ error: 'Ismeretlen hiba' }));
        throw new Error(errorData.error || 'Törlés sikertelen');
      }

      const data = await response.json();
      setDocuments(previous => previous.filter(d => d.id !== doc.id));
      onChanged?.();
      
      // Show success message
      showToast(data.message || 'Dokumentum sikeresen törölve', 'success');
    } catch (error) {
      console.error('Error deleting document:', error);
      const errorMessage = error instanceof Error ? error.message : 'Hiba történt a törlés során';
      showToast(errorMessage, 'error');
    }
  };

  const handleUpdateDocumentTags = async (doc: PatientDocument, nextTags: string[]) => {
    if (!patientId) return;

    const response = await fetch(`/api/patients/${patientId}/documents/${doc.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ tags: nextTags }),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({ error: 'Ismeretlen hiba' }));
      throw new Error(errorData.error || 'Címkék mentése sikertelen');
    }

    const data = await response.json();
    const updatedDoc: PatientDocument = data.document;
    setDocuments((prev) => prev.map((d) => (d.id === updatedDoc.id ? { ...d, ...updatedDoc } : d)));
    onChanged?.();
    loadAvailableTags();
    showToast('Címkék sikeresen mentve', 'success');
  };

  const addTag = (tagToAdd?: string) => {
    const tag = tagToAdd || newTag.trim();
    if (tag && !tags.includes(tag)) {
      // Check if adding OP tag and selected files are not images
      const isOPTag = tag.toLowerCase() === 'op' || tag.toLowerCase() === 'orthopantomogram';
      if (isOPTag && selectedFiles.length > 0) {
        const invalidFiles = selectedFiles.filter(file => !file.type.startsWith('image/'));
        if (invalidFiles.length > 0) {
          showToast('OP tag-gel csak képfájlok tölthetők fel. Kérjük, válasszon ki képfájlokat vagy távolítsa el a nem képfájlokat.', 'error');
          return;
        }
      }

      // Check if adding foto tag and selected files are not images
      const isFotoTag = tag.toLowerCase() === 'foto';
      if (isFotoTag && selectedFiles.length > 0) {
        const invalidFiles = selectedFiles.filter(file => !file.type.startsWith('image/'));
        if (invalidFiles.length > 0) {
          showToast('Foto tag-gel csak képfájlok tölthetők fel. Kérjük, válasszon ki képfájlokat vagy távolítsa el a nem képfájlokat.', 'error');
          return;
        }
      }

      if (tagStringIsPortraitTag(tag) && selectedFiles.length > 0) {
        const invalidFiles = selectedFiles.filter((file) => !file.type.startsWith('image/'));
        if (invalidFiles.length > 0) {
          showToast(
            'Portré / önarckép címkével csak képfájlok tölthetők fel. Kérjük, válasszon képet, vagy távolítsa el a nem képfájlokat.',
            'error'
          );
          return;
        }
      }
      
      setTags([...tags, tag]);
      setNewTag('');
      setShowTagSuggestions(false);
      setSelectedTagIndex(-1);
    }
  };

  const handleTagInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (selectedTagIndex >= 0 && filteredTags[selectedTagIndex]) {
        addTag(filteredTags[selectedTagIndex]);
      } else if (newTag.trim()) {
        addTag();
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedTagIndex(prev => 
        prev < filteredTags.length - 1 ? prev + 1 : prev
      );
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedTagIndex(prev => prev > 0 ? prev - 1 : -1);
    } else if (e.key === 'Escape') {
      setShowTagSuggestions(false);
      setSelectedTagIndex(-1);
    }
  };

  // Close suggestions when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        tagInputRef.current &&
        !tagInputRef.current.contains(event.target as Node) &&
        tagSuggestionsRef.current &&
        !tagSuggestionsRef.current.contains(event.target as Node)
      ) {
        setShowTagSuggestions(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  const removeTag = (tagToRemove: string) => {
    setTags(tags.filter(tag => tag !== tagToRemove));
  };

  const formatFileSize = (bytes: number): string => {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
    return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
  };

  if (!patientId) {
    return (
      <div className="card">
        <p className="text-gray-500 dark:text-gray-400 text-sm">Mentse el a beteget a dokumentumok feltöltéséhez</p>
      </div>
    );
  }

  return (
    <div className="card">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-lg font-semibold text-gray-900 dark:text-gray-100 flex items-center">
          <File className="w-5 h-5 mr-2 text-medical-primary" />
          Dokumentumok{!loadError && !loading && ` (${documents.length})`}
        </h4>
        <div className="flex flex-wrap gap-2">
          {canUpload && (
            <button type="button" className="btn-secondary min-h-11 text-sm" id="neak-open"
              onClick={() => setNeakOpen(open => !open)} aria-expanded={neakOpen}>
              <Package className="mr-2 h-4 w-4"/>
              {packageEnabled ? 'NEAK-kérelem' : '152-es kérelem'}
            </button>
          )}
          {canUpload && !isViewOnly && (
            <>
              <button
                type="button"
                onClick={() => setShowRequestWizard(true)}
                className="btn-secondary text-sm"
              >
                <FileQuestion className="w-4 h-4 mr-2" />
                Dokumentum bekérése
              </button>
              <button
                type="button"
                disabled={uploading}
                onClick={chooseUpload}
                className="btn-primary text-sm"
              >
                <Upload className="w-4 h-4 mr-2" />
                Feltöltés
              </button>
            </>
          )}
        </div>
      </div>

      {patientId && canUpload && !isViewOnly && (
        <DocumentRequestSendWizard
          isOpen={showRequestWizard}
          onClose={() => setShowRequestWizard(false)}
          patientId={patientId}
          patientName={patientName}
          mode="admin"
        />
      )}

      {canUpload && neakOpen && (isPatientDirty ? (
        <p role="alert" className="my-4 rounded-lg bg-amber-50 p-3 text-amber-950">
          A kérelem előtt mentse a módosításokat. Ezután friss vizsgálati adatokkal ellenőrizheti az iratokat.
        </p>
      ) : (
        <NeakRequest
          key={[patientId, episodeId, clinicalReviewId, ...documents.map(doc => [doc.id, doc.updatedAt].join('/'))].join(':')}
          patientId={patientId} episodeId={episodeId} clinicalReviewId={clinicalReviewId}
          standalone={!packageEnabled}
          onClose={() => setNeakOpen(false)}
          onUpload={!isViewOnly ? chooseUpload : undefined}
        />
      ))}

      {canUpload && !isViewOnly && (
        <input ref={fileInputRef} id="patient-upload-files" type="file" className="hidden"
          accept={fileAccept} multiple disabled={uploading}
          onChange={event => {
            if (event.target.files?.length) handleFileSelect(event.target.files);
            event.target.value = '';
          }}
        />
      )}
      {/* Upload Form */}
      {showUploadForm && canUpload && !isViewOnly && (
        <fieldset disabled={uploading} className="min-w-0 mb-6 p-4 bg-gray-50 dark:bg-gray-800/60 rounded-lg border-2 border-dashed border-gray-300 dark:border-gray-700">
          <div className="space-y-4">
            <div>
              <label htmlFor="patient-upload-files" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                Fájl kiválasztása
              </label>
              <div
                className={`border-2 border-dashed rounded-lg p-6 text-center cursor-pointer transition-colors ${
                  isDragging
                    ? 'border-medical-primary bg-medical-primary/5'
                    : 'border-gray-300 dark:border-gray-700 hover:border-gray-400'
                }`}
                onDragEnter={handleDragEnter}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                role="button"
                tabIndex={uploading ? -1 : 0}
                onKeyDown={event => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload className="w-8 h-8 mx-auto mb-2 text-gray-400 dark:text-gray-500" />
                <p className="text-sm text-gray-600 dark:text-gray-400">
                  {selectedFiles.length > 0 
                    ? `${selectedFiles.length} fájl kiválasztva` 
                    : 'Kattintson vagy húzza ide a fájlokat'}
                </p>
                {selectedFiles.length > 0 && (
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                    Összesen: {formatFileSize(selectedFiles.reduce((sum, file) => sum + file.size, 0))}
                  </p>
                )}
              </div>
            </div>

            {selectedFiles.length === 0 && (
              <button type="button" className="btn-secondary" onClick={() => setShowUploadForm(false)}>
                Mégse
              </button>
            )}
            {uploadFailed && selectedFiles.length > 0 && (
              <p role="alert" className="break-words text-sm text-red-700 dark:text-red-300">
                Sikertelen feltöltés: {selectedFiles.map(file => file.name).join(', ')}.
                Újrapróbáláskor csak ezek a fájlok kerülnek feltöltésre.
              </p>
            )}
            {selectedFiles.length > 0 && (
              <>
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    Kiválasztott fájlok ({selectedFiles.length})
                  </label>
                  <div className="mb-4 p-3 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-lg max-h-40 overflow-y-auto">
                    <ul className="space-y-1">
                      {selectedFiles.map((file, index) => (
                        <li key={index} className="text-sm text-gray-700 dark:text-gray-300 flex items-center justify-between">
                          <span className="flex-1 truncate">{file.name}</span>
                          <span className="text-xs text-gray-500 dark:text-gray-400 ml-2">{formatFileSize(file.size)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    Leírás (opcionális - minden fájlhoz ugyanaz)
                  </label>
                  <textarea
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    className="form-input"
                    rows={3}
                    placeholder="Dokumentum leírása..."
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    Címkék
                  </label>
                  <div className="flex flex-wrap gap-2 mb-2">
                    {tags.map((tag) => (
                      <span
                        key={tag}
                        className="inline-flex items-center px-3 py-1 rounded-full text-xs font-medium bg-medical-primary text-white"
                      >
                        {tag}
                        <button
                          type="button"
                          onClick={() => removeTag(tag)}
                          className="ml-2 hover:text-gray-200"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                  {availableTags.length > 0 && (
                    <div className="mb-3">
                      <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">Gyors címkék</p>
                      <div className="flex flex-wrap gap-2 max-h-28 overflow-y-auto pr-1">
                        {availableTags.map((availableTag) => {
                          const isSelected = tags.some(
                            (selectedTag) =>
                              selectedTag.toLowerCase() === availableTag.toLowerCase()
                          );
                          return (
                            <button
                              key={availableTag}
                              type="button"
                              onClick={() => addTag(availableTag)}
                              disabled={isSelected}
                              className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors ${
                                isSelected
                                  ? 'bg-gray-100 dark:bg-gray-800 text-gray-400 dark:text-gray-500 border-gray-200 dark:border-gray-800 cursor-not-allowed'
                                  : 'bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-300 border-gray-300 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-700'
                              }`}
                              title={`${availableTag} címke hozzáadása`}
                            >
                              {availableTag}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  <div className="relative flex gap-2">
                    <div className="flex-1 relative">
                      <input
                        ref={tagInputRef}
                        type="text"
                        value={newTag}
                        onChange={(e) => setNewTag(e.target.value)}
                        onKeyDown={handleTagInputKeyDown}
                        onFocus={() => {
                          // Re-trigger filtering when input is focused
                          if (newTag.trim() && availableTags.length > 0) {
                            const term = newTag.toLowerCase();
                            const filtered = availableTags
                              .filter(tag => 
                                tag && 
                                typeof tag === 'string' &&
                                tag.toLowerCase().includes(term) && 
                                !tags.includes(tag)
                              )
                              .slice(0, 10);
                            setFilteredTags(filtered);
                            setShowTagSuggestions(filtered.length > 0);
                          }
                        }}
                        className="form-input w-full"
                        placeholder="Új címke (pl. OP, orthopantomogram) - Enter vagy + gomb a hozzáadáshoz"
                      />
                      {showTagSuggestions && filteredTags.length > 0 && (
                        <div
                          ref={tagSuggestionsRef}
                          className="absolute z-10 w-full mt-1 bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-700 rounded-md shadow-lg max-h-48 overflow-y-auto"
                        >
                          {filteredTags.map((tag, index) => (
                            <button
                              key={tag}
                              type="button"
                              onClick={() => addTag(tag)}
                              className={`w-full text-left px-4 py-2 hover:bg-gray-100 dark:hover:bg-gray-700 focus:bg-gray-100 focus:outline-none ${
                                index === selectedTagIndex ? 'bg-gray-100 dark:bg-gray-800' : ''
                              }`}
                            >
                              {tag}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => addTag()}
                      className="btn-secondary"
                      disabled={!newTag.trim()}
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowUploadForm(false);
                      setUploadFailed(false);
                      setSelectedFiles([]);
                      setDescription('');
                      setTags([]);
                      setNewTag('');
                    }}
                    className="btn-secondary"
                  >
                    Mégse
                  </button>
                  <button
                    type="button"
                    onClick={handleUpload}
                    disabled={uploading || loading || selectedFiles.length === 0}
                    className="btn-primary"
                  >
                    {uploading 
                      ? `Feltöltés… ${uploadProgress}%`
                      : `${uploadFailed ? "Újrapróbálás" : "Feltöltés"} (${selectedFiles.length} fájl)`}
                  </button>
                </div>
              </>
            )}
          </div>
        </fieldset>
      )}

      {/* Documents List */}
      {loadError && (
        <div role="alert" className="my-4 text-sm text-red-700 dark:text-red-300">
          A dokumentumok listája nem tölthető be. {documents.length > 0 && 'A látható lista hiányos lehet.'}
          <button type="button" className="btn-secondary ml-2" onClick={() => setDocumentAttempt(n => n + 1)}>Újrapróbálás</button>
        </div>
      )}
      {loading ? (
        <div className="text-center py-8 text-gray-500 dark:text-gray-400">Betöltés...</div>
      ) : documents.length === 0 ? loadError ? null : (
        <div className="text-center py-8 text-gray-500 dark:text-gray-400">
          <File className="w-12 h-12 mx-auto mb-2 text-gray-300" />
          <p>Nincsenek dokumentumok</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {documents.map((doc) => (
            <DocumentCard
              key={doc.id}
              document={doc}
              patientId={patientId}
              canDelete={canDelete}
              canEditTags={canUpload && !isViewOnly}
              availableTags={availableTags}
              onDownload={handleDownload}
              onDelete={handleDelete}
              onUpdateTags={handleUpdateDocumentTags}
              onPreview={(d) => setPreviewDocument(d)}
              formatFileSize={formatFileSize}
              annotationsBatchReady={annotationByDocId !== null}
              thumbnailAnnotations={
                doc.id && annotationByDocId ? annotationByDocId[doc.id] ?? [] : []
              }
            />
          ))}
        </div>
      )}

      {patientId && (
        <LightboxModal
          isOpen={!!previewDocument}
          document={previewDocument}
          documents={documents}
          patientId={patientId}
          onClose={() => setPreviewDocument(null)}
          onDownload={handleDownload}
          canAnnotate={canUpload && !isViewOnly}
          onAnnotationsUpdated={() => void loadAnnotationBatch()}
        />
      )}
    </div>
  );
}

