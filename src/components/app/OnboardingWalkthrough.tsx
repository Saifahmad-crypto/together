import { useEffect } from 'react';
import { X, Loader2, Check, Mail, Users, LogOut, File, Shield, Star, Clock, Settings, Search, Trash, Heart, Mic } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useToast } from '@/components/ui/Toast';

interface OnboardingStep {
  id: string;
  title: string;
  description: string;
  completed: boolean;
}

export function OnboardingWalkthrough() {
  const { toast } = useToast();
  const [steps, setSteps] = useState<OnboardingStep[]>(() => {
    // Check localStorage for completion status
    const saved = localStorage.getItem('together_onboarding');
    if (saved) {
      const parsed = JSON.parse(saved);
      return parsed.steps.map((s: any) => ({ ...s, completed: s.completed ?? false }));
    }
    return [
      { id: 'onboard1', title: 'Welcome to TOGETHER', description: 'Create your first room and start sharing files with friends.', completed: false },
      { id: 'onboard2', title: 'Create a Room', description: 'Set up a private room for you and your collaborators.', completed: false },
      { id: 'onboard3', title: 'Invite Members', description: 'Share an invitation link with friends to join your room.', completed: false },
      { id: 'onboard4', title: 'Upload & Share Files', description: 'Drag and drop files or use TUS resumable upload.', completed: false },
      { id: 'onboard5', title 'Chat & Collaborate', description: 'Message in realtime, star important files, and manage permissions.', completed: false },
    ];
  });

  useEffect(() => {
    // Save completion status to localStorage
    const toSave = steps.map(s => ({ ...s, completed: s.completed }));
    localStorage.setItem('together_onboarding', JSON.stringify({ steps: toSave }));
  }, [steps]);

  const completeStep = (id: string) => {
    setSteps(prev =>
      prev.map(step => (step.id === id ? { ...step, completed: true } : step))
    );
    toast({
      tone: 'success',
      title: 'Onboarding step completed',
      description: 'Great progress!',
    });
  };

  // Check if all steps are complete
  const allCompleted = steps.every(s => s.completed);

  if (allCompleted) {
    return null; // Onboarding complete, render nothing (or redirect)
  }

  return (
    <div className="min-h-screen bg-background p-4 md:p-8">
      <div className="max-w-2xl mx-auto">
        {/* Step indicator */}
        <div className="grid grid-cols-5 gap-2 mb-8 py-2 {steps.map(s => s.completed ? 'bg-primary' : 'bg-secondary')}" aria-label="Progress steps" />

        {/* Completed steps summary */}
        {steps.filter(s => s.completed).map(step => (
          <div key={step.id} className="mt-4 p-3 bg-primary-soft text-primary rounded mb-2">
            <strong>{step.title}:</strong> {step.description}
          </div>
        ))}

        {/* Current step */}
        {!allCompleted && (
          <div className="mt-8 p-6 bg-surface rounded-2xl border border-line">
            <h2 className="text-xl font-bold text-ink mb-4">{steps[0].title}</h2>
            <p className="text-[13px] text-ink-2 mb-4">{steps[0].description}</p>

            <div className="space-y-4">
              {/* Onboarding actions - simplified to just close onboarding */}
              <button
                onClick={() => setSteps([])}
                className="w-full py-2 px-4 rounded-md font-medium bg-primary text-white hover:bg-primary-dark transition-colors"
                aria-label="Skip onboarding"
              >
                Skip onboarding
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}