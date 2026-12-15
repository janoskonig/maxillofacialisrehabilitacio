'use client';

import { useCallback, useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { PortalDocumentUpload } from './PortalDocumentUpload';
import { FileText, Download, Image as ImageIcon } from 'lucide-react';
import { DocumentListThumbnail } from '@/components/messaging/DocumentListThumbnail';
import { getPortalDocumentInlineUrl, isPdfDocument } from '@/lib/document-inline-url';
import { format } from 'date-fns';
import { hu } from 'date-fns/locale';
import { useToast } from '@/contexts/ToastContext';

interface Document {
  id: string;
  filename: string;
  fileSize: number;
  mimeType: string | null;
  description: string | null;
  tags: string[];
  uploadedAt: string;
  uploadedBy?: string;
  uploadedByName?: string;
}

export function PatientDocumentsList() {
  const router = useRouter();
  const { showToast } = useToast();
  const [loading, setLoading] = useState(true);
  const [documents, setDocuments] = useState<Document[]>([]);
  const [loadError, setLoadError] = useState(false);
  const latest = useRef(0);
  const [patientEmail, setPatientEmail] = useState<string | null>(null);

  const fetchPatientInfo = useCallback(async () => {
    try {
      const response = await fetch('/api/patient-portal/patient', {
        credentials: 'include',
      });

      if (response.status === 401) {
        router.push('/patient-portal');
        return;
      }

      const data = await response.json();
      if (data.patient) {
        setPatientEmail(data.patient.email || null);
      }
    } catch (error) {
      console.error('Error fetching patient info:', error);
    }
  }, [router]);

  const fetchDocuments = useCallback(async () => {
    const version = ++latest.current;
    try {
      const response = await fetch('/api/patient-portal/documents', {
        credentials: 'include',
      });

      if (response.status === 401) {
        router.push('/patient-portal');
        return;
      }

      if (!response.ok) throw new Error('A dokumentumok betöltése nem sikerült.');
      const data = await response.json();
      if (version !== latest.current) return;
      setLoadError(false);
      setDocuments(data.documents || []);
    } catch (error) {
      console.error('Hiba a dokumentumok betöltésekor:', error);
      if (version === latest.current) setLoadError(true);
    } finally {
      if (version === latest.current) setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    fetchPatientInfo();
    fetchDocuments();
  }, [fetchPatientInfo, fetchDocuments]);

  const handleDownload = async (doc: Document) => {
    try {
      const response = await fetch(`/api/patient-portal/documents/${doc.id}/download`, {
        credentials: 'include',
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || 'Letöltés sikertelen');
      }

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = doc.filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);

      showToast('Dokumentum letöltve', 'success');
    } catch (error) {
      console.error('Hiba a dokumentum letöltésekor:', error);
      showToast('Hiba történt a dokumentum letöltésekor', 'error');
    }
  };

  const formatFileSize = (bytes: number): string => {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-medical-primary"></div>
        <span className="ml-3 text-gray-600 dark:text-gray-400">Betöltés...</span>
      </div>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 sm:gap-4">
        <div className="flex-1 min-w-0">
          <h1 className="text-xl sm:text-2xl lg:text-3xl font-bold text-gray-900 dark:text-gray-100 flex items-center gap-2">
            <FileText className="w-5 h-5 sm:w-6 sm:h-6 lg:w-8 lg:h-8 text-medical-primary flex-shrink-0" />
            Dokumentumok
          </h1>
          <p className="text-sm sm:text-base text-gray-600 dark:text-gray-400 mt-1 sm:mt-2">
            Itt találhatja az összes dokumentumát és tölthet fel újakat.
          </p>
        </div>
      </div>

      {/* Document Upload Cards */}
      <div className="space-y-4">
        <h2 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-gray-100">
          Dokumentumok feltöltése
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <PortalDocumentUpload
            title="OP (máshol készített)"
            description="Máshol készített panorámaröntgen"
            tag="op"
            icon={<ImageIcon className="w-5 h-5 sm:w-6 sm:h-6" />}
            onUploaded={fetchDocuments}
            uploadedDocuments={documents}
          />
          <PortalDocumentUpload
            title="Önarckép"
            description="Arc- és szájfotó"
            tag="foto"
            icon={<ImageIcon className="w-5 h-5 sm:w-6 sm:h-6" />}
            onUploaded={fetchDocuments}
            uploadedDocuments={documents}
          />
          <PortalDocumentUpload
            title="Zárójelentés"
            description="Kezelés zárójelentése"
            tag="zarojelentes"
            icon={<FileText className="w-5 h-5 sm:w-6 sm:h-6" />}
            onUploaded={fetchDocuments}
            uploadedDocuments={documents}
          />
          <PortalDocumentUpload
            title="Ambuláns lap"
            description="Ambuláns kezelési lap"
            tag="ambulans lap"
            icon={<FileText className="w-5 h-5 sm:w-6 sm:h-6" />}
            onUploaded={fetchDocuments}
            uploadedDocuments={documents}
          />
        </div>

        <PortalDocumentUpload title="Egyéb dokumentum" description="Más típusú dokumentum feltöltése"
          tag="" icon={<FileText className="w-5 h-5" />} onUploaded={fetchDocuments} />
      </div>

      {/* All Documents List */}
      <div className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 p-4 sm:p-6">
        <h2 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-gray-100 mb-3 sm:mb-4">
          Összes dokumentum
        </h2>

        {loadError && (
          <div role="alert" className="mb-4 text-sm">
            A dokumentumok nem tölthetők be. {documents.length > 0 && 'A lista elavult lehet.'}
            <button type="button" className="btn-secondary ml-2" onClick={fetchDocuments}>Újrapróbálás</button>
          </div>
        )}
        {documents.length === 0 ? !loadError && (
          <div className="text-center py-8 text-gray-500 dark:text-gray-400">
            <FileText className="w-12 h-12 mx-auto mb-3 text-gray-300 dark:text-gray-600" />
            <p className="text-sm">Még nincsenek dokumentumok</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {documents.map((doc) => {
              const isPdf = isPdfDocument(doc.mimeType, doc.filename);
              return (
                <div
                  key={doc.id}
                  className="border border-gray-200 dark:border-gray-800 rounded-lg overflow-hidden hover:shadow-md transition-shadow"
                >
                  {/* Thumbnail */}
                  <div
                    className="relative aspect-square bg-gray-100 dark:bg-gray-800 cursor-pointer group"
                    onClick={() => {
                      const url = isPdf
                        ? getPortalDocumentInlineUrl(doc.id)
                        : `/api/patient-portal/documents/${doc.id}/download`;
                      window.open(url, '_blank', 'noopener,noreferrer');
                    }}
                  >
                    <DocumentListThumbnail
                      documentId={doc.id}
                      filename={doc.filename}
                      mimeType={doc.mimeType}
                      patientId={null}
                      portalMode
                      size="lg"
                    />
                  </div>
                  
                  {/* Document Info */}
                  <div className="p-3 sm:p-4">
                    <div className="flex items-start justify-between gap-2 mb-2">
                      <div className="flex-1 min-w-0">
                        <p className="font-medium text-sm sm:text-base text-gray-900 dark:text-gray-100 truncate mb-1" title={doc.filename}>
                          {doc.filename}
                        </p>
                        {doc.description && (
                          <p className="text-xs sm:text-sm text-gray-600 dark:text-gray-400 line-clamp-2 mb-2">{doc.description}</p>
                        )}
                      </div>
                    </div>
                    
                    <div className="flex items-center gap-2 text-[10px] sm:text-xs text-gray-500 dark:text-gray-400 mb-2 flex-wrap">
                      <span>{formatFileSize(doc.fileSize)}</span>
                      <span>•</span>
                      <span>{format(new Date(doc.uploadedAt), 'yyyy. MMMM d.', { locale: hu })}</span>
                      {doc.uploadedByName && (
                        <>
                          <span>•</span>
                          <span>
                            Feltöltötte: {doc.uploadedBy === patientEmail ? 'Ön' : doc.uploadedByName}
                          </span>
                        </>
                      )}
                    </div>
                    
                    {doc.tags && doc.tags.length > 0 && (
                      <div className="flex gap-1 flex-wrap mb-2">
                        {doc.tags.map((tag, idx) => (
                          <span
                            key={idx}
                            className="px-1.5 sm:px-2 py-0.5 bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-400 rounded text-[10px] sm:text-xs"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                    
                    <button
                      onClick={() => handleDownload(doc)}
                      className="btn-secondary w-full flex items-center justify-center gap-1.5 sm:gap-2 text-xs sm:text-sm px-2 sm:px-3 py-1.5 sm:py-2"
                    >
                      <Download className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                      Letöltés
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
