import { useRef, useState, type ReactNode } from 'react';
import { Alert, Button, Input, Modal, Spin } from 'antd';
import { v4 as uuid } from 'uuid';
import { trpc } from '../../utils/trpc';
import css from './anonymization.module.css';

export interface ReviewTarget {
    pairId: string;
    revision: string;
    fieldId: string;
    subjectId?: string;
    rowId?: string;
}

const commentDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function ReviewComments({ target, fieldName, table, fieldType, visit, details, onClose }: {
    target: ReviewTarget;
    fieldName: string;
    table: string;
    fieldType?: string;
    visit?: string;
    details: { label: string; value: ReactNode }[];
    onClose: () => void;
}) {
    const [draft, setDraft] = useState('');
    const submission = useRef<{ requestId: string; body: string }>();
    const history = trpc.data.getAnonymizationReviewComments.useInfiniteQuery({ target }, {
        getNextPageParam: page => page.nextCursor, retry: false, refetchOnWindowFocus: true
    });
    const addComment = trpc.data.addAnonymizationReviewComment.useMutation({ retry: false });
    const comments = history.data?.pages.flatMap(page => page.comments) ?? [];
    const body = draft.trim();

    const submit = async () => {
        if (!body || addComment.isPending) return;
        if (submission.current?.body !== body) submission.current = { body, requestId: uuid() };
        try {
            await addComment.mutateAsync({ target, ...submission.current });
        } catch {
            return;
        }
        submission.current = undefined;
        setDraft('');
        await history.refetch();
    };

    return <Modal className={css.reviewModal} title={fieldName} open onCancel={onClose} footer={null} width={680} centered
        keyboard={!addComment.isPending} closable={!addComment.isPending} maskClosable={false}>
        <ul className={css.reviewMeta} aria-label='Field details'>
            <li>Field ID {target.fieldId}</li><li>{table}</li>
            {fieldType && <li>{fieldType}</li>}
            {visit && <li>{visit}</li>}
        </ul>
        <dl className={css.reviewDetails}>{details.map(({ label, value }) => <div key={label}>
            <dt>{label}</dt><dd>{value}</dd>
        </div>)}</dl>

        {(comments.length > 0 || history.isLoading || history.isError) && <section className={css.commentHistory} aria-label='Comment history'>
            {history.isLoading && <Spin aria-label='Loading comments' />}
            {history.isError && <Alert type='error' showIcon message={history.isFetchNextPageError ? 'Could not load older comments.' : 'Could not load comments.'}
                action={!history.isFetchNextPageError && <Button size='small' onClick={() => void history.refetch()}>Retry</Button>} />}
            {comments.length > 0 && <ul className={css.commentList} aria-live='polite'>
                {comments.map(comment => <li key={comment.id}>
                    <div className={css.commentByline}>
                        <strong>{comment.authorName}</strong>
                        <time dateTime={new Date(comment.createdAt).toISOString()}>{commentDate.format(comment.createdAt)}</time>
                    </div>
                    <p>{comment.body}</p>
                </li>)}
            </ul>}
            {history.hasNextPage && <Button className={css.olderComments} type='link' size='small'
                onClick={() => void history.fetchNextPage()} loading={history.isFetchingNextPage}>Load older comments</Button>}
        </section>}

        <form className={css.commentForm} onSubmit={event => { event.preventDefault(); void submit(); }}>
            <Input.TextArea aria-label='Write a comment' placeholder='Write a comment…' value={draft}
                onChange={event => setDraft(event.target.value)} autoSize={{ minRows: 2, maxRows: 5 }} maxLength={4000} disabled={addComment.isPending} />
            {addComment.isError && <Alert type='error' showIcon message={
                addComment.error?.data?.code === 'CONFLICT'
                    ? addComment.error.message : 'Could not post the comment. Your draft is still here.'
            } />}
            <Button type='primary' htmlType='submit' disabled={!body} loading={addComment.isPending}>Add comment</Button>
        </form>
    </Modal>;
}
