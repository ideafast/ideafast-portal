import { Fragment, useState } from 'react';
import { Alert, Button, Checkbox, Empty, Segmented, Spin } from 'antd';
import { CommentOutlined, DownOutlined, RightOutlined } from '@ant-design/icons';
import { enumDataTypes } from '@itmat-broker/itmat-types';
import { trpc } from '../../utils/trpc';
import explorer from '../dataExplorer/dataExplorer.module.css';
import { compareLabels } from '../dataExplorer/records';
import css from './anonymization.module.css';
import { ReviewComments, type ReviewTarget } from './reviewComments';

interface Pair {
    id: string;
    revision: string;
    sourceName: string;
    targetName: string;
    sourceVersion: string;
    targetVersion: string;
}

interface ComparedValue {
    value?: unknown;
    label?: string;
    visit: string;
    unit?: string;
}

interface Row {
    rowId?: string;
    fieldId: string;
    fieldName: string;
    originalType?: enumDataTypes;
    treatment?: string;
    original: ComparedValue | null;
    anonymized: ComparedValue | null;
}

type Group = { id: string; heading?: string; rows: Row[] };
type Mode = 'dictionary' | 'patient';

const originalTypeLabels: Record<enumDataTypes, string> = {
    [enumDataTypes.INTEGER]: 'Whole number',
    [enumDataTypes.DECIMAL]: 'Decimal number',
    [enumDataTypes.STRING]: 'Text',
    [enumDataTypes.BOOLEAN]: 'True / false',
    [enumDataTypes.DATETIME]: 'Date and time',
    [enumDataTypes.FILE]: 'File',
    [enumDataTypes.JSON]: 'Structured data',
    [enumDataTypes.CATEGORICAL]: 'Category'
};

export function AnonymizationPage() {
    const comparisons = trpc.data.getAnonymizationComparisons.useQuery(undefined, { retry: false });
    const [selectedPair, setSelectedPair] = useState<string>();
    const pair = comparisons.data?.find(option => option.id === selectedPair) ?? comparisons.data?.[0];

    return <section className={explorer.page}>
        <div className={explorer.layout}>
            <header className={explorer.heading}>
                <h1>Anonymization</h1>
                {!!comparisons.data && comparisons.data.length > 1 && <div className={explorer.dataset}>
                    <label htmlFor='comparison-pair'>Comparison</label>
                    <select className={css.select} id='comparison-pair' value={pair?.id} onChange={event => setSelectedPair(event.target.value)}>
                        {comparisons.data.map(item => <option key={item.id} value={item.id}>{item.sourceName} → {item.targetName}</option>)}
                    </select>
                </div>}
            </header>
            {comparisons.isLoading && <div className={explorer.welcome}><Spin aria-label='Loading comparisons' /></div>}
            {comparisons.isError && <Alert type='error' message='Could not load anonymization comparisons.' />}
            {comparisons.isSuccess && !pair && <div className={explorer.welcome}>
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description='No comparison available for your account.' />
            </div>}
            {pair && <ComparisonBrowser key={pair.id} pair={pair} />}
        </div>
    </section>;
}

function ComparisonBrowser({ pair }: { pair: Pair }) {
    const [mode, setMode] = useState<Mode>('dictionary');
    const overview = trpc.data.getAnonymizationOverview.useQuery({ pairId: pair.id, includeSubjects: false }, { retry: false });
    const patients = trpc.data.getAnonymizationOverview.useQuery({ pairId: pair.id }, { enabled: mode === 'patient', retry: false });
    const [selectedTable, setSelectedTable] = useState<string>();
    const [subject, setSubject] = useState<string>();
    const tables = overview.data?.tables ?? [];
    const table = selectedTable && tables.includes(selectedTable) ? selectedTable : tables[0];

    if (overview.isLoading) return <div className={explorer.welcome}><Spin aria-label='Loading tables' /></div>;
    if (overview.isError) return <Alert type='error' message='Could not load the comparison. Check access to both datasets.' />;
    if (!table) return <div className={explorer.welcome}><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description='No clinical tables available.' /></div>;
    const subjects = patients.data?.subjects ?? [];

    return <>
        <div className={`${css.comparison} ${css.toolbar}`}>
            <Segmented<Mode> aria-label='Comparison view' value={mode} onChange={setMode}
                options={[{ label: 'Field dictionary', value: 'dictionary' }, { label: 'By patient', value: 'patient' }]} />
            <div className={css.tableSelect}>
                <label htmlFor='comparison-table'>Table</label>
                <select className={css.select} id='comparison-table' value={table} onChange={event => setSelectedTable(event.target.value)}>
                    {tables.map(name => <option key={name} value={name}>{name}</option>)}
                </select>
            </div>
        </div>
        {mode === 'dictionary' ? <FieldDictionary key={table} pair={pair} table={table} /> : <div className={css.workspace}>
            <aside className={css.patients} aria-label='Patients'>
                <h2>Patients {patients.data && <span>{subjects.length.toLocaleString()}</span>}</h2>
                {patients.isLoading && <Spin aria-label='Loading patients' />}
                {patients.isError && <Alert type='error' message='Could not load patients.' />}
                <ul className={explorer.choiceList} aria-label='Patients to compare'>
                    {subjects.map(patient => <li key={patient.id}>
                        <button type='button' aria-pressed={subject === patient.id} onClick={() => setSubject(patient.id)}>{patient.label}</button>
                    </li>)}
                </ul>
                {patients.data && !subjects.length && <p>No patients available.</p>}
            </aside>
            <PatientComparison pair={pair} table={table} subject={subject} />
        </div>}
    </>;
}

function FieldDictionary({ pair, table }: { pair: Pair; table: string }) {
    const rules = trpc.data.getAnonymizationFieldRules.useQuery({ pairId: pair.id, table }, { retry: false });
    const [expandedField, setExpandedField] = useState<string>();
    const [reviewField, setReviewField] = useState<string>();
    const rows = rules.data?.slice().sort((a, b) => compareLabels(a.fieldId, b.fieldId));
    const review = rows?.find(row => row.fieldId === reviewField);

    return <section className={css.comparison} aria-label='Field dictionary'>
        <div className={css.sectionHeading}><h2>{table}</h2></div>
        {rules.isLoading && <div className={explorer.loading}><Spin aria-label='Loading field rules' /></div>}
        {rules.isError && <Alert type='error' message='Could not load the field rules.' />}
        {rows && <table className={`${css.values} ${css.rules}`}>
            <colgroup><col className={css.fieldColumn} /><col className={css.typeColumn} /><col /><col /><col /><col className={css.actionColumn} /></colgroup>
            <thead><tr>
                <th scope='col'>Field</th>
                <th scope='col'>Original type</th>
                <th scope='col'><DatasetHeading label='Original handling' name={pair.sourceName} version={pair.sourceVersion} /></th>
                <th scope='col'><DatasetHeading label='Proposed handling' name={pair.targetName} version={pair.targetVersion} /></th>
                <th scope='col'>Algorithm / logic</th>
                <th scope='col' className={css.actions}>Actions</th>
            </tr></thead>
            <tbody>
                {rows.map(row => {
                    const expanded = expandedField === row.fieldId;
                    const name = row.fieldName || row.fieldId;
                    const toggleMappings = () => setExpandedField(current => current === row.fieldId ? undefined : row.fieldId);
                    return <Fragment key={row.fieldId}>
                        <tr className={css.ruleRow} onClick={toggleMappings}>
                            <th scope='row'><button type='button' className={css.ruleToggle} aria-expanded={expanded}
                                aria-label={`${expanded ? 'Hide' : 'Show'} mappings for ${name} (${row.fieldId})`}
                                onClick={event => { event.stopPropagation(); toggleMappings(); }}>
                                {expanded ? <DownOutlined /> : <RightOutlined />}
                                <span className={css.field}><strong>{name}</strong>{name !== row.fieldId && <small>{row.fieldId}</small>}</span>
                            </button></th>
                            <td>{originalTypeLabels[row.originalType] ?? 'Unknown'}</td>
                            <td>{row.rule.original}</td><td>{row.rule.proposed}</td><td>{row.rule.logic}</td>
                            <td className={css.actions}><Button type='text' icon={<CommentOutlined />} title='Review comments'
                                aria-label={`Review comments for ${name}`} onClick={event => { event.stopPropagation(); setReviewField(row.fieldId); }} /></td>
                        </tr>
                        {expanded && <tr className={css.exampleRow}><td colSpan={6}>
                            <FieldRuleMappings pairId={pair.id} table={table} fieldId={row.fieldId} treatment={row.treatment} />
                        </td></tr>}
                    </Fragment>;
                })}
                {!rows.length && <tr><td className={css.empty} colSpan={6}>No fields available in this table.</td></tr>}
            </tbody>
        </table>}
        {review && <ReviewComments target={{ pairId: pair.id, revision: pair.revision, fieldId: review.fieldId }}
            fieldName={review.fieldName || review.fieldId} table={table} fieldType={originalTypeLabels[review.originalType]}
            details={[
                ...(review.rule.original && review.rule.original !== '—' ? [{ label: 'Original handling', value: review.rule.original }] : []),
                { label: 'Proposed handling', value: review.rule.proposed },
                { label: 'Algorithm / logic', value: review.rule.logic }
            ]} onClose={() => setReviewField(undefined)} />}
    </section>;
}

function FieldRuleMappings({ pairId, table, fieldId, treatment }: { pairId: string; table: string; fieldId: string; treatment?: string }) {
    const query = trpc.data.getAnonymizationFieldMappings.useQuery({ pairId, table, fieldId }, {
        retry: false, refetchOnWindowFocus: false, staleTime: 5 * 60_000
    });
    if (query.isLoading) return <div className={explorer.loading}><Spin aria-label='Loading field mappings' /></div>;
    if (query.isError) return <Alert type='error' message='Could not load mappings for this field.'
        action={<Button size='small' onClick={() => void query.refetch()}>Retry</Button>} />;
    if (!query.data) return null;
    const { mappings, examples, originalOptions, anonymizedOptions } = query.data;
    const hasOptions = originalOptions.length > 0 || anonymizedOptions.length > 0;
    if (!mappings.length && !hasOptions && !examples.length) return <p className={css.missing}>No value mapping configured for this field.</p>;
    const missing = treatment === 'removed by plan' ? 'Removed' : 'Blanked';
    const renderRows = (rows: typeof mappings) => rows.map(({ original, anonymized }, index) => <tr key={index}>
        <td><ValueCell value={original} missing='Missing' /></td>
        <td><ValueCell value={anonymized} missing={missing} /></td>
    </tr>);
    return <table className={css.examples} aria-label='Field mappings'>
        <thead><tr><th scope='col'>Original value</th><th scope='col'>Anonymized value</th></tr></thead>
        {!!mappings.length && <tbody>{renderRows(mappings)}</tbody>}
        {hasOptions && <tbody>
            <tr><th scope='rowgroup' colSpan={2}>Allowed options</th></tr>
            <tr>{[originalOptions, anonymizedOptions].map((options, index) => <td key={index}>
                {options.length ? <ul className={css.mappingOptions}>{options.map(option => <li key={String(option.value)}>
                    <ValueCell value={option} missing='—' />
                </li>)}</ul> : '—'}
            </td>)}</tr>
        </tbody>}
        {!!examples.length && <tbody>
            <tr><th scope='rowgroup' colSpan={2}>Illustrative examples</th></tr>
            {renderRows(examples)}
        </tbody>}
    </table>;
}

function PatientComparison({ pair, table, subject }: { pair: Pair; table: string; subject?: string }) {
    const [changesOnly, setChangesOnly] = useState(false);
    const comparison = trpc.data.getAnonymizationComparison.useQuery({
        pairId: pair.id, subjectId: subject ?? '', table
    }, { enabled: !!subject, retry: false });
    const groups = comparison.data ? groupVisits(comparison.data.rows).map(group => ({
        ...group, rows: changesOnly ? group.rows.filter(changed) : group.rows
    })) : [];

    return <section className={css.comparison} aria-label='Side-by-side comparison'>
        <div className={css.sectionHeading}>
            <h2>{table}</h2>
            {!!comparison.data?.rows.length && <Checkbox checked={changesOnly} onChange={event => setChangesOnly(event.target.checked)}>Changes only</Checkbox>}
        </div>
        {subject && comparison.isLoading && <div className={explorer.loading}><Spin aria-label='Loading matching records' /></div>}
        {comparison.isError && <Alert type='error' message='Could not load the selected patient and table.' />}
        {comparison.data && <div className={css.patientPair}>
            <div><span>Original patient ID</span><strong>{comparison.data.originalSubjectId}</strong></div>
            <div><span>Anonymized patient ID</span><strong>{comparison.data.anonymizedSubjectId}</strong></div>
        </div>}
        {(!subject || comparison.data) && <ComparisonTable pair={pair} table={table} groups={groups} subjectId={subject}
            emptyText={!subject ? 'Select a patient to compare the two versions.' : changesOnly ? 'No changes in this table.' : 'No records for this patient in this table.'} />}
    </section>;
}

function ComparisonTable({ pair, table, groups, emptyText, subjectId }: {
    pair: Pair; table: string; groups: Group[]; emptyText: string; subjectId?: string
}) {
    const [review, setReview] = useState<{ target: ReviewTarget; row: Row; visit?: string }>();
    const visible = groups.filter(group => group.rows.length);
    return <><table className={css.values}>
        <colgroup><col className={css.fieldColumn} /><col /><col /><col className={css.actionColumn} /></colgroup>
        <thead><tr>
            <th scope='col'>Field</th>
            <th scope='col'><DatasetHeading label='Original' name={pair.sourceName} version={pair.sourceVersion} /></th>
            <th scope='col'><DatasetHeading label='Anonymized' name={pair.targetName} version={pair.targetVersion} /></th>
            <th scope='col' className={css.actions}>Actions</th>
        </tr></thead>
        {visible.map(group => <tbody key={group.id}>
            {group.heading && <tr className={css.visitHeading}><th scope='rowgroup' colSpan={4}>{group.heading}</th></tr>}
            {group.rows.map(row => <tr key={row.rowId ?? row.fieldId}>
                <th scope='row'><div className={css.field}>
                    <strong>{row.fieldName || row.fieldId}</strong>
                    {row.fieldName !== row.fieldId && <small>{row.fieldId}</small>}
                </div></th>
                <td><ValueCell value={row.original} missing='No original record' /></td>
                <td className={changed(row) ? css.changed : undefined}>
                    <ValueCell value={row.anonymized} missing={missingValueLabel(row.treatment)}
                        blanked={row.original?.value != null && row.anonymized?.value == null} />
                    {row.original && row.anonymized && row.original.visit !== row.anonymized.visit &&
                        <small className={css.visitNote}>Visit {row.anonymized.visit || 'not recorded'}</small>}
                </td>
                <td className={css.actions}>
                    <Button
                        type='text'
                        icon={<CommentOutlined />}
                        title='Review comments'
                        aria-label={`Review comments for ${row.fieldName || row.fieldId}${group.heading ? `, ${group.heading}` : ''}`}
                        onClick={() => setReview({
                            target: {
                                pairId: pair.id, revision: pair.revision, fieldId: row.fieldId,
                                subjectId,
                                rowId: group.id === 'repeated' ? undefined : row.rowId
                            },
                            row,
                            visit: group.heading
                        })}
                    />
                </td>
            </tr>)}
        </tbody>)}
        {!visible.length && <tbody><tr><td className={css.empty} colSpan={4}>{emptyText}</td></tr></tbody>}
    </table>
    {review && <ReviewComments target={review.target} fieldName={review.row.fieldName || review.row.fieldId} table={table}
        fieldType={review.row.originalType && originalTypeLabels[review.row.originalType]} visit={review.visit}
        details={[
            { label: 'Original value', value: <ValueCell value={review.row.original} missing='No original record' /> },
            { label: 'Anonymized value', value: <ValueCell value={review.row.anonymized} missing={missingValueLabel(review.row.treatment)} /> }
        ]} onClose={() => setReview(undefined)} />}
    </>;
}

function DatasetHeading({ label, name, version }: { label: string; name: string; version: string }) {
    return <div className={css.datasetHeading}><span>{label}</span><strong>{name}</strong><small>Version {version}</small></div>;
}

function ValueCell({ value, missing, blanked }: { value: Pick<ComparedValue, 'value' | 'label' | 'unit'> | null; missing: string; blanked?: boolean }) {
    if (!value) return <span className={css.missing}>{missing}</span>;
    if (value.value == null) return <span className={css.missing}>{blanked ? 'Blanked' : 'Missing'}</span>;
    const text = comparableValue(value.value);
    return <>{value.label && value.label !== text ? `${value.label} (${text})` : text}{value.unit ? ` ${value.unit}` : ''}</>;
}

function visitOf(row: Row) {
    return row.original?.visit ?? row.anonymized?.visit ?? '';
}

function sameValue(a: ComparedValue | null, b: ComparedValue | null) {
    if (!a || !b) return a === b;
    return a.label === b.label && comparableValue(a.value) === comparableValue(b.value);
}

function groupVisits(rows: Row[]): Group[] {
    const groups = new Map<string, Row[]>();
    const byField = new Map<string, Row[]>();
    const visits = new Set(rows.map(visitOf).filter(Boolean));
    const stable = new Set<string>();
    for (const row of rows) {
        const fieldRows = byField.get(row.fieldId) ?? [];
        fieldRows.push(row);
        byField.set(row.fieldId, fieldRows);
    }
    const repeated: Row[] = [];
    for (const [id, fieldRows] of Array.from(byField)) {
        const first = fieldRows[0];
        if (visits.size > 1 && fieldRows.length === visits.size &&
            new Set(fieldRows.map(visitOf).filter(Boolean)).size === visits.size &&
            fieldRows.every(row => row.original?.visit === row.anonymized?.visit &&
                sameValue(row.original, first.original) && sameValue(row.anonymized, first.anonymized))) {
            stable.add(id);
            repeated.push(first);
        }
    }
    for (const row of rows) {
        if (stable.has(row.fieldId)) continue;
        const visit = visitOf(row);
        const list = groups.get(visit) ?? [];
        list.push(row);
        groups.set(visit, list);
    }
    const result = Array.from(groups, ([visit, rows]) => ({ id: `visit:${visit}`, heading: visit ? `Visit ${visit}` : 'No visit recorded', rows }))
        .sort((a, b) => compareLabels(a.id, b.id));
    if (repeated.length) result.unshift({ id: 'repeated', heading: 'Same across recorded visits', rows: repeated });
    for (const group of result) group.rows.sort((a, b) => compareLabels(a.fieldId, b.fieldId));
    return result;
}

function changed(row: Row) {
    return row.original?.visit !== row.anonymized?.visit || !sameValue(row.original, row.anonymized);
}

function comparableValue(value: unknown) {
    if (value == null) return null;
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function missingValueLabel(treatment?: string) {
    if (treatment === 'removed by plan') return 'Removed';
    if (treatment === 'file content pending review' || treatment === 'unreviewed narrative or device metadata') return 'Pending review';
    return 'No matching record';
}
