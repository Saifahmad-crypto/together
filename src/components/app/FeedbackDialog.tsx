import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { X, Check, Send, AlertCircle, Loader2, Mail, Flag, Info } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useToast } from '@/components/ui/Toast';

interface FeedbackSubmission {
  id: string;
  category: 'bug' | 'feature' | 'feedback';
  title: string;
  description: string;
  userId?: string;
  appVersion: string;
  timestamp: string;
}

interface FeedbackFormState {
  category: 'bug' | 'feature' | 'feedback';
  title: string;
  description: string;
  submitting: boolean;
  error: string | null;
}

export function FeedbackDialog() {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<FeedbackFormState>({
    category: 'bug',
    title: '',
    description: '',
    submitting: false,
    error: null,
  });
  const [reports, setReports] = useState<FeedbackSubmission[]>([]);
  const [loadingReports, setLoadingReports] = useState(true);

  // Load existing reports (admin-only would be separate)
  useEffect(() => {
    // In production, this would fetch from an admin endpoint
    // For now, just initialize empty
    setLoadingReports(false);
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const { category, title, description } = form;

    if (!title.trim() || !description.trim()) {
      setForm(prev => ({ ...prev, error: 'Title and description are required' }));
      return;
    }

    setForm(prev => ({ ...prev, submitting: true, error: null }));

    try {
      const res = await apiFetch('/api/feedback', {
        method: 'POST',
        body: JSON.stringify({
          category,
          title: title.trim(),
          description: description.trim(),
          appVersion: '0.1.0',
          timestamp: new Date().toISOString(),
        }),
        credentials: 'same-origin',
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error ?? 'Submission failed');
      }

      const data = await res.json();
      setForm(prev => ({
        category,
        title: '',
        description: '',
        submitting: false,
        error: null,
      }));

      toast({
        tone: 'success',
        title: 'Feedback submitted',
        description: 'Thank you for helping us improve TOGETHER!',
      });

      // Reset form
      setForm({
        category: 'bug',
        title: '',
        description: '',
        submitting: false,
        error: null,
      });
    } catch (err: any) {
      console.error('[feedback] submit error:', err);
      setForm(prev => ({
        ...prev,
        submitting: false,
        error: err?.message ?? 'Failed to submit feedback',
      }));
      toast({
        tone: 'error',
        title: 'Failed to submit feedback',
        description: err?.message ?? 'Please try again later.',
      });
    }
  };

  const categories = [
    { label: 'Bug Report', value: 'bug', description: 'Something is broken or not working as expected' },
    { label: 'Feature Suggestion', value: 'feature', description: 'Add a new feature or improve existing functionality' },
    { label: 'General Feedback', value: 'feedback', description: 'Share your thoughts or experience with the product' },
  ];

  return (
    <div className="fixed inset-0 z-50 backdrop-blur-sm bg-black/50 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl w-full max-w-md mx-4 transform scale-100 transition-transform" style="animation: popIn 0.3s cubic-bezier(0.16, 1, 0.3, 1)">
        {/* Header */}
        <div className="p-6 border-b border-line">
          <h2 className="text-xl font-bold text-ink">Send Feedback</h2>
          <p className="text-[13px] text-ink-2 mt-1">Help us improve TOGETHER</p>
          <button
            onClick={() => setOpen(false)}
            className="absolute top-3 right-3 text-ink-2 hover:text-ink flex items-center gap-1 p-1 rounded-none"
            aria-label="Close feedback dialog"
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>

        {/* Form */}
        <div className="p-6">
          {/* Category selector */}
          <div className="mb-4">
            <label className="block text-[12px] font-medium text-ink-2 mb-1">Category</label>
            <div className="space-y-2">
              {categories.map(cat => (
                <label key={cat.value} className="flex items-center gap-2 rounded-md p-2 cursor-pointer {form.category === cat.value ? 'bg-primary-soft text-primary' : 'text-ink-2 hover:bg-surface-2 transition-colors'}" role="radio">
                  <input
                    type="radio"
                    name="category"
                    value={cat.value}
                    checked={form.category === cat.value}
                    onChange={(e) => setForm(prev => ({ ...prev, category: e.target.value }))}
                    className="hidden peer"
                  />
                  <div className="flex-1 flex items-center gap-2">
                    <span className={cat.value === form.category ? 'font-medium text-primary' : 'text-ink-2'}>{cat.label}</span>
                    <span className="text-[10px] text-ink-2/{cat.value === form.category ? '100' : '50'}">{cat.description}</span>
                  </div>
                </label>
              ))}
            </div>
          </div>

          <div className="mb-4">
            <label className="block text-[12px] font-medium text-ink-2 mb-1">Short Title</label>
            <input
              type="text"
              value={form.title}
              onChange={(e) =>
                setForm(prev => ({ ...prev, title: e.target.value.trim() }))
              }
              placeholder="e.g. File upload fails randomly"
              className="w-full py-2 px-3 rounded-md border border-line text-[13px] focus:border-primary focus:outline-none transition-colors"
              maxLength={100}
              aria-label="Short title for feedback"
            />
          </div>

          <div className="mb-4">
            <label className="block text-[12px] font-medium text-ink-2 mb-1">Description</label>
            <textarea
              value={form.description}
              onChange={(e) =>
                setForm(prev => ({ ...prev, description: e.target.value.trim() }))
              }
              rows={4}
              placeholder="Describe the issue, what you expected, and steps to reproduce. Optional: include app version and browser."
              className="w-full py-2 px-3 rounded-md border border-line text-[13px] resize-none focus:border-primary focus:outline-none transition-colors min-h-[80px]"
              aria-label="Detailed description of feedback"
            /></textarea>
          </div>

          {/* Error message */}
          {form.error && (
            <p className="mt-2 text-[12px] text-danger">{form.error}</p>
          )}

          {/* Submit button */}
          <button
            onClick={handleSubmit}
            disabled={form.submitting}
            className="w-full py-2 px-4 rounded-md font-medium {form.submitting ? 'opacity-50 cursor-not-allowed' : 'bg-primary text-white hover:bg-primary-dark transition-colors'}"
            aria-label="Submit feedback"
          >
            {form.submitting ? (
              <Loader2 className="size-4 me-2 mr-n1" aria-hidden />
            ) : (
              'Send Feedback'
            )}
          </button>
        </div>

        {/* Footer stats */}
        <div className="p-3 border-t border-line text-[10px] text-ink-2">
          • Your feedback is anonymous unless you include your user ID
          • Rate limited to 1 submission per 10 minutes per user
          • No passwords, tokens, or file contents are collected
        </div>
      </div>
    </div>
  );
}