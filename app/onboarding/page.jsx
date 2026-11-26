'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { actions } from '@/lib/demo';
import { ONBOARDING_STEPS } from '@/lib/ui/onboarding-steps';

export default function OnboardingPage() {
  const [i, setI] = useState(0);
  const router = useRouter();
  const step = ONBOARDING_STEPS[i];
  const last = i === ONBOARDING_STEPS.length - 1;
  const finish = () => { actions.finishOnboarding(); router.push('/today'); };
  return (
    <div className="onboarding">
      <div className="ob-card">
        <div className="ob-progress">{Array.from({length: ONBOARDING_STEPS.length}).map((_,k) => <span key={k} className={k<=i?'on':''} />)}</div>
        <div className="ob-step">第 {i+1} / {ONBOARDING_STEPS.length} 步</div>
        <h1>{step.title}</h1>
        <p className="small">{step.desc}</p>
        {step.input ? <input className="ob-input" placeholder={step.input} /> : null}
        <div className="ob-actions">
          {i > 0 ? <button className="pill" onClick={() => setI(i-1)}>上一步</button> : null}
          {!last ? <button className="pill primary" onClick={() => setI(i+1)}>下一步</button> : null}
          {last ? <button className="pill primary" onClick={finish}>进入 Today</button> : null}
          <button className="pill ghost" onClick={finish}>跳过</button>
        </div>
      </div>
    </div>
  );
}
