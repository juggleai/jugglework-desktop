import { createRoot } from 'react-dom/client';
import { DownloadedReviewWorkbench } from '@/react-app/domains/reviews/downloaded-review-workbench';
import '@/app/index.css';

createRoot(document.getElementById('root')!).render(
  <div className="relative flex h-dvh w-full overflow-hidden">
    <div aria-hidden="true" style={{ width: 48, flexShrink: 0 }} />
    <DownloadedReviewWorkbench workspaceId="fixture-workspace" reviewId={null}
      onOpenConnection={() => { throw new Error('Unexpected Connect navigation'); }}
      onOpenReviewSession={() => { throw new Error('Unexpected session navigation'); }} />
  </div>,
);
