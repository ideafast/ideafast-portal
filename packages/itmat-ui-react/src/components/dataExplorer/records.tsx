import { useState } from 'react';
import { Alert, Input, Select, Spin, Table } from 'antd';
import type { TableColumnsType } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { enumASTNodeTypes, enumConditionOps, enumDataTransformationOperation, IData, IField, IValueVerifier } from '@itmat-broker/itmat-types';
import { trpc } from '../../utils/trpc';
import css from './dataExplorer.module.css';

type ReadScope = { studyId: string; versionId: string[] | null };
type RecordRow = Pick<Partial<IData>, 'fieldId' | 'properties' | 'value'>;
type Transformation = { operationName: enumDataTransformationOperation; params: Record<string, unknown> };
const propertyLabels: Record<string, string> = { subjectId: 'Patient ID', visitId: 'Visit' };
const fieldsPerRequest = 8;
const propertiesPresent: IValueVerifier = {
    formula: expression(enumASTNodeTypes.VARIABLE, 'properties'),
    condition: enumConditionOps.GENERALISNOTNULL, value: '', parameters: {}
};
const patientDirectory: Transformation[] = [
    {
        operationName: enumDataTransformationOperation.FILTER,
        params: { filters: { populated: [propertiesPresent] } }
    },
    {
        operationName: enumDataTransformationOperation.GROUP,
        params: { keys: ['studyId', 'properties.subjectId'], skipUnmatch: true }
    },
    {
        operationName: enumDataTransformationOperation.COUNT,
        params: {
            addedKeyRules: [{
                key: expression(enumASTNodeTypes.VALUE, 'patientId'),
                value: expression(enumASTNodeTypes.VARIABLE, 'properties.subjectId')
            }]
        }
    }
];

export function compareLabels(a: string, b: string): number {
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

export function useTablePatients(scope: ReadScope, fields: IField[]) {
    const { data, isLoading, isError } = useTableData<{ patientId?: string | number | null }>(scope, fields, 'roster', patientDirectory);
    const ids = data?.flatMap(({ patientId }) => patientId != null && patientId !== '' ? [String(patientId)] : []);
    return { data: ids && Array.from(new Set(ids)).sort(compareLabels), isLoading, isError };
}

export function FieldRecords({ field, studyId, versionId, onPatient }: ReadScope & { field: IField; onPatient: (id: string) => void }) {
    const records = trpc.data.getStudyData.useQuery(
        { studyId, versionId, fieldIds: [field.fieldId], useCache: false },
        { staleTime: 60_000, refetchOnWindowFocus: false, retry: false }
    );
    const [search, setSearch] = useState('');
    const rows: RecordRow[] | undefined = Array.isArray(records.data) ? records.data : undefined;
    const properties = field.properties ?? [];
    const canSearch = properties.some(({ name }) => name === 'subjectId' || name === 'visitId');
    const term = search.trim().toLocaleLowerCase();
    const filtered = rows?.filter(row => !term || ['subjectId', 'visitId'].some(name =>
        formatValue(row.properties?.[name]).toLocaleLowerCase().includes(term)));
    const columns: TableColumnsType<RecordRow> = [
        ...properties.map(({ name }) => ({
            title: propertyLabels[name] ?? name,
            dataIndex: ['properties', name],
            key: `property:${name}`,
            render: (value: unknown) => name === 'subjectId' && value != null && value !== ''
                ? <button type='button' className={css.patientLink} onClick={() => onPatient(String(value))}>{formatValue(value)}</button>
                : formatValue(value)
        })),
        { title: field.unit ? `Value (${field.unit})` : 'Value', dataIndex: 'value', key: 'value', render: value => formatValue(value, field) }
    ];

    return <section className={css.results}>
        <div className={css.resultsHeader}>
            <div>
                <h3>{field.fieldName || field.fieldId}</h3>
                {field.description && <p>{field.description}</p>}
            </div>
            {canSearch && !!rows?.length && <Input aria-label='Filter by patient ID or visit' placeholder='Filter by patient ID or visit'
                prefix={<SearchOutlined />} allowClear value={search} onChange={event => setSearch(event.target.value)} />}
        </div>
        {records.isLoading && <div className={css.loading}><Spin aria-label='Loading records' /></div>}
        {(records.isError || (records.isSuccess && !rows)) && <Alert type='error' message='Could not load records for this field.' />}
        {filtered && <RecordTable key={term} columns={columns} rows={filtered} emptyText={term ? 'No matching records.' : 'No records for this field.'} />}
    </section>;
}

export function PatientRecords({ studyId, versionId, fields, patientId }: ReadScope & { fields: IField[]; patientId: string }) {
    const [selectedVisit, setSelectedVisit] = useState<string>();
    const [search, setSearch] = useState('');
    const records = useTableData<RecordRow>({ studyId, versionId }, fields, 'patient', patientFilter(patientId));
    const rows = records.data?.filter(row => row.properties?.subjectId != null && String(row.properties.subjectId) === patientId);
    const visits = rows && Array.from(new Set(rows.map(visitId))).sort((a, b) => {
        if (!a || !b) return Number(!a) - Number(!b);
        return compareLabels(a, b);
    });
    const visit = selectedVisit != null && visits?.includes(selectedVisit) ? selectedVisit : undefined;
    const fieldById = new Map(fields.map(field => [field.fieldId, field]));
    const term = search.trim().toLocaleLowerCase();
    const filtered = rows?.filter(row => {
        const id = row.fieldId ?? '';
        const label = `${fieldById.get(id)?.fieldName ?? ''} ${id}`;
        return (visit === undefined || visitId(row) === visit) && label.toLocaleLowerCase().includes(term);
    }).sort((a, b) => {
        const aName = fieldById.get(a.fieldId ?? '')?.fieldName || a.fieldId || '';
        const bName = fieldById.get(b.fieldId ?? '')?.fieldName || b.fieldId || '';
        return compareLabels(visitId(a), visitId(b)) || compareLabels(aName, bName);
    });
    const columns: TableColumnsType<RecordRow> = [
        { title: 'Visit', key: 'visit', width: '20%', render: (_, row) => visitId(row) || 'No visit recorded' },
        {
            title: 'Field', dataIndex: 'fieldId', key: 'fieldId', width: '45%',
            render: (id: string) => {
                const name = fieldById.get(id)?.fieldName;
                return <div className={css.fieldName}>
                    <strong>{name || id}</strong>
                    {name && name !== id && <small>{id}</small>}
                </div>;
            }
        },
        {
            title: 'Value', dataIndex: 'value', key: 'value', render: (value: unknown, row) => {
                const field = fieldById.get(row.fieldId ?? '');
                return <>{formatValue(value, field)} {value != null && field?.unit && <span className={css.unit}>{field.unit}</span>}</>;
            }
        }
    ];

    return <section className={css.results}>
        <div className={css.resultsHeader}>
            <h3>Patient <span className={css.patientId}>{patientId}</span></h3>
            {!!visits?.length && <div className={css.patientFilters}>
                <div className={css.visitPicker}>
                    <label htmlFor='explorer-visit'>Visit</label>
                    <Select<string> id='explorer-visit' value={visit === undefined ? 'all' : `visit:${visit}`}
                        onChange={value => setSelectedVisit(value === 'all' ? undefined : value.slice('visit:'.length))}
                        options={[
                            { value: 'all', label: 'All visits' },
                            ...visits.map(id => ({ value: `visit:${id}`, label: id || 'No visit recorded' }))
                        ]} />
                </div>
                <Input aria-label='Filter patient fields' placeholder='Filter fields' prefix={<SearchOutlined />}
                    allowClear value={search} onChange={event => setSearch(event.target.value)} />
            </div>}
        </div>
        {records.isLoading && <div className={css.loading}><Spin aria-label='Loading patient records' /></div>}
        {records.isError && <Alert type='error' message='Could not load records for this patient.' />}
        {filtered && <RecordTable key={JSON.stringify([visit, term])} columns={columns} rows={filtered} scrollWithPage
            emptyText={term ? 'No matching fields.' : 'No records for this patient in this table.'} />}
    </section>;
}

function useTableData<T>({ studyId, versionId }: ReadScope, fields: IField[], group: string, operations: Transformation[]) {
    const { client } = trpc.useUtils();
    const fieldIds = fields.map(field => field.fieldId).sort(compareLabels);
    return useQuery({
        queryKey: ['data-explorer', studyId, versionId, fieldIds, group, operations],
        queryFn: async ({ signal }) => {
            const rows: T[] = [];
            for (let index = 0; index < fieldIds.length; index += fieldsPerRequest) {
                signal?.throwIfAborted();
                const result = await client.data.getStudyData.query({
                    studyId, versionId, fieldIds: fieldIds.slice(index, index + fieldsPerRequest), useCache: false,
                    aggregation: { [group]: operations }
                }, { signal });
                const data = Array.isArray(result) ? undefined : result[group];
                if (!Array.isArray(data)) throw new Error('Unexpected explorer result');
                rows.push(...data as T[]);
            }
            return rows;
        },
        staleTime: group === 'roster' ? 5 * 60_000 : 60_000,
        refetchOnWindowFocus: false,
        retry: false
    });
}

function expression(type: enumASTNodeTypes, value: string) {
    return { type, value, operator: null, children: null, parameters: {} };
}

function patientFilter(patientId: string): Transformation[] {
    const subjectMatches: IValueVerifier = {
        formula: expression(enumASTNodeTypes.VARIABLE, 'properties.subjectId'),
        condition: enumConditionOps.STRINGEQUAL, value: patientId, parameters: {}
    };
    const filters: Record<string, IValueVerifier[]> = { text: [propertiesPresent, subjectMatches] };
    if (Number.isFinite(Number(patientId)) && String(Number(patientId)) === patientId) {
        filters.number = [propertiesPresent, { ...subjectMatches, condition: enumConditionOps.NUMERICALEQUAL, value: Number(patientId) }];
    }
    return [{ operationName: enumDataTransformationOperation.FILTER, params: { filters } }];
}

function visitId(row: RecordRow): string {
    return String(row.properties?.visitId ?? '');
}

function formatValue(value: unknown, field?: IField): string {
    if (value == null) return '—';
    const code = typeof value === 'object' ? JSON.stringify(value) : String(value);
    const option = field?.categoricalOptions?.find(option => option.code === code);
    return option?.description && option.description !== code ? `${option.description} (${code})` : code;
}

function RecordTable({ columns, rows, emptyText, scrollWithPage = false }: {
    columns: TableColumnsType<RecordRow>; rows: RecordRow[]; emptyText: string; scrollWithPage?: boolean
}) {
    const virtual = !scrollWithPage && rows.length > 100;
    return <Table<RecordRow>
        size='middle'
        tableLayout='fixed'
        columns={columns}
        dataSource={rows.map((row, index) => ({ ...row, key: index }))}
        locale={{ emptyText }}
        pagination={false}
        virtual={virtual}
        scroll={virtual ? { y: 550 } : undefined}
    />;
}
