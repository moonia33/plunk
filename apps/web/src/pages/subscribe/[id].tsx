import {Button, IconSpinner} from '@plunk/ui';
import {Check} from 'lucide-react';
import {useRouter} from 'next/router';
import React, {useCallback, useEffect, useRef, useState} from 'react';

import {
  CardIntro,
  ErrorCard,
  InlineError,
  LoadingCard,
  RecipientShell,
  ResultState,
  RichText,
  useRecipient,
} from '../../components/list-management/ListManagement';
import {network} from '../../lib/network';
import type {ContactInfo} from '../../lib/snooze';
import {getSourceEmailId, sourceEmailQuery} from '../../lib/sourceEmail';

export default function Subscribe() {
  const router = useRouter();
  const {id} = router.query;
  const {state, updateContact} = useRecipient(id);

  const [subscribing, setSubscribing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const autoConfirmTried = useRef(false);

  const handleSubscribe = useCallback(async () => {
    if (typeof id !== 'string') return;
    try {
      setSubscribing(true);
      setActionError(null);
      const data = await network.fetch<ContactInfo>(
        'POST',
        `/contacts/public/${id}/subscribe${sourceEmailQuery(router.query)}`,
      );
      updateContact(data);
    } catch {
      // Translated copy rather than the server's English message; see useRecipient.
      setActionError(state.status === 'ready' ? state.translator.t('pages.common.actionFailed') : null);
    } finally {
      setSubscribing(false);
    }
  }, [id, router.query, state, updateContact]);

  // A link from an email (`?e=`) is the recipient confirming their address, so
  // subscribe on arrival instead of asking for a second click. This runs in the
  // browser only: link scanners that merely fetch the URL never trigger it. A
  // hand-built link without `?e=` still shows the button.
  const fromEmail = getSourceEmailId(router.query) !== undefined;
  const shouldAutoConfirm = state.status === 'ready' && !state.contact.subscribed && fromEmail;
  useEffect(() => {
    if (!shouldAutoConfirm || autoConfirmTried.current) return;
    autoConfirmTried.current = true;
    void handleSubscribe();
  }, [shouldAutoConfirm, handleSubscribe]);

  if (state.status === 'loading' || (shouldAutoConfirm && !actionError)) {
    return (
      <RecipientShell page="subscribe" loading>
        <LoadingCard />
      </RecipientShell>
    );
  }

  if (state.status === 'error') {
    return (
      <RecipientShell page="subscribe" translator={state.translator}>
        <ErrorCard translator={state.translator} message={state.message} />
      </RecipientShell>
    );
  }

  const {contact, translator} = state;

  if (contact.subscribed) {
    return (
      <RecipientShell page="subscribe" translator={translator}>
        <ResultState icon={Check} title={translator.t('pages.subscribe.successTitle')}>
          <RichText template={translator.t('pages.subscribe.successDescription')} values={{projectName: contact.projectName, email: contact.email}} />
        </ResultState>
      </RecipientShell>
    );
  }

  return (
    <RecipientShell page="subscribe" translator={translator}>
      <div className="flex flex-col gap-6 p-6 sm:p-8">
        <CardIntro title={translator.t('pages.subscribe.title')}>
          <RichText template={translator.t('pages.subscribe.description')} values={{projectName: contact.projectName, email: contact.email}} />
        </CardIntro>

        <InlineError message={actionError} />

        <Button
          size="lg"
          className="w-full"
          disabled={subscribing}
          aria-busy={subscribing || undefined}
          onClick={() => void handleSubscribe()}
        >
          {subscribing ? (
            <>
              <IconSpinner size="sm" />
              {translator.t('pages.subscribe.buttonLoading')}
            </>
          ) : (
            translator.t('pages.subscribe.button')
          )}
        </Button>
      </div>
    </RecipientShell>
  );
}
