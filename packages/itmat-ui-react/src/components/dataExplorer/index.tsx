import { useState } from 'react';
import { Alert, Empty, Input, Segmented, Select, Spin } from 'antd';
import { SearchOutlined, TableOutlined, UserOutlined } from '@ant-design/icons';
import { enumDataTypes, IField, IStudy } from '@itmat-broker/itmat-types';
import { trpc } from '../../utils/trpc';
import { FieldRecords, PatientRecords, compareLabels, useTablePatients } from './records';
import css from './dataExplorer.module.css';

type Mode = 'patient' | 'field';
const modes = [
    { value: 'patient' as const, label: 'By patient', icon: <UserOutlined /> },
    { value: 'field' as const, label: 'By field', icon: <TableOutlined /> }
];

export function DataExplorerPage() {
    const studies = trpc.study.getStudies.useQuery({});
    const [studyId, setStudyId] = useState<string>();
    const options = studies.data?.map(study => ({ value: study.id, label: study.name }))
        .sort((a, b) => compareLabels(a.label, b.label));
    const study = studies.data?.find(option => option.id === studyId);
    const releases = study?.dataVersions.slice(0, study.currentDataVersion + 1) ?? [];
    const release = releases.at(-1);

    return <section className={css.page}>
        <div className={css.layout}>
            <header className={css.heading}>
                <div>
                    <h1>Data Explorer</h1>
                    {study && <p>{release ? `Release ${release.version}${release.tag ? ` · ${release.tag}` : ''}` : 'Unversioned data'}</p>}
                </div>
                <div className={css.dataset}>
                    <label htmlFor='explorer-dataset'>Dataset</label>
                    <Select<string>
                        id='explorer-dataset'
                        showSearch
                        virtual={false}
                        optionFilterProp='label'
                        placeholder='Select a dataset'
                        value={studyId}
                        options={options}
                        loading={studies.isLoading}
                        disabled={!options?.length}
                        onChange={setStudyId}
                    />
                </div>
            </header>
            {studies.isError && <Alert type='error' message='Could not load datasets.' />}
            {!study && studies.isSuccess && <div className={css.welcome}>
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={options?.length ? 'Select a dataset to start reviewing.' : 'No datasets available.'} />
            </div>}
            {study && <StudyExplorer key={study.id} study={study} versionId={release ? releases.map(version => version.id) : null} />}
        </div>
    </section>;
}

function StudyExplorer({ study, versionId }: { study: IStudy; versionId: string[] | null }) {
    const fields = trpc.data.getStudyFields.useQuery({ studyId: study.id, versionId });
    const [mode, setMode] = useState<Mode>('patient');
    const [table, setTable] = useState('');
    const [tableSearch, setTableSearch] = useState('');
    const [fieldId, setFieldId] = useState('');
    const [patientId, setPatientId] = useState('');

    const byTable = new Map<string, IField[]>();
    for (const field of fields.data ?? []) {
        if (field.dataType === enumDataTypes.FILE) continue;
        const tableLabel = field.metadata?.table;
        const tableName = (typeof tableLabel === 'string' ? tableLabel.trim() : '') || 'No table assigned';
        const group = byTable.get(tableName) ?? [];
        group.push(field);
        byTable.set(tableName, group);
    }
    const tables = Array.from(byTable.keys()).sort(compareLabels);
    const visibleTables = tables.filter(name => name.toLocaleLowerCase().includes(tableSearch.trim().toLocaleLowerCase()));
    const tableFields = byTable.get(table) ?? [];
    const patientFields = tableFields.filter(field => field.properties?.some(property => property.name === 'subjectId'));
    const sortedFields = tableFields.slice().sort((a, b) => compareLabels(a.fieldName || a.fieldId, b.fieldName || b.fieldId));
    const field = sortedFields.find(option => option.fieldId === fieldId) ?? sortedFields[0];
    const fieldChoices = sortedFields.map(option => ({
        id: option.fieldId,
        label: option.fieldName || option.fieldId,
        detail: option.fieldName && option.fieldName !== option.fieldId ? option.fieldId : undefined
    }));

    function viewPatient(id: string) {
        setPatientId(id);
        setMode('patient');
    }

    if (fields.isError) return <Alert type='error' message='Could not load fields. Check your dataset access.' />;
    if (fields.isLoading) return <div className={css.welcome}><Spin aria-label='Loading tables' /></div>;
    if (!tables.length) return <div className={css.welcome}>
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description='No clinical or derived fields available.' />
    </div>;

    return <div className={css.workspace}>
        <aside className={css.sidebar} aria-label='Browse tables'>
            <h2>Tables</h2>
            <Input aria-label='Search tables' placeholder='Search tables' prefix={<SearchOutlined />} allowClear
                value={tableSearch} onChange={event => setTableSearch(event.target.value)} />
            <ul className={css.tableList}>
                {visibleTables.map(name => <li key={name}>
                    <button type='button' aria-pressed={table === name} onClick={() => { setTable(name); setFieldId(''); }} title={name}>
                        <span>{name}</span><span>{byTable.get(name)?.length}</span>
                    </button>
                </li>)}
            </ul>
            {!visibleTables.length && <p className={css.hint}>No matching tables.</p>}
        </aside>
        <section className={css.content} aria-label='Review data'>
            <div className={css.contentHeader}>
                <h2>{table || 'Review data'}</h2>
                <Segmented<Mode> aria-label='Review mode' options={modes} value={mode} onChange={setMode} />
            </div>
            {mode === 'patient' && <>
                {!table && <p className={css.hint}>Choose a table to see its patients.</p>}
                {table && !patientFields.length && <p className={css.hint}>This table has no patient-level fields.</p>}
                {!!patientFields.length && <div className={css.patientWorkspace}>
                    <PatientChoices studyId={study.id} versionId={versionId}
                        fields={patientFields} patientId={patientId} onSelect={setPatientId} />
                    {patientId ? <PatientRecords key={JSON.stringify([table, patientId])}
                        studyId={study.id} versionId={versionId} fields={patientFields} patientId={patientId} />
                        : <p className={css.hint}>Select a patient to view their records.</p>}
                </div>}
            </>}
            {mode === 'field' && <>
                {!table && <p className={css.hint}>Choose a table to browse its fields.</p>}
                {!!fieldChoices.length && <Choices title='Fields' choices={fieldChoices} selected={field?.fieldId} onSelect={setFieldId} />}
                {field && <FieldRecords key={field.fieldId} field={field} studyId={study.id} versionId={versionId} onPatient={viewPatient} />}
            </>}
        </section>
    </div>;
}

function PatientChoices({ studyId, versionId, fields, patientId, onSelect }: {
    studyId: string; versionId: string[] | null; fields: IField[]; patientId: string; onSelect: (id: string) => void
}) {
    const patients = useTablePatients({ studyId, versionId }, fields);
    if (patients.isLoading) return <div className={css.loading}><Spin aria-label='Loading patients in this table' /></div>;
    if (patients.isError) return <Alert type='error' message='Could not load the patient list.' />;
    if (!patients.data?.length) return <p className={css.hint}>No patients have records in this table.</p>;
    return <Choices title='Patients in this table' choices={patients.data.map(id => ({ id, label: id }))}
        selected={patientId} onSelect={onSelect} />;
}

function Choices({ title, choices, selected, onSelect }: {
    title: string; choices: { id: string; label: string; detail?: string }[]; selected?: string; onSelect: (id: string) => void
}) {
    return <section className={css.choices}>
        <h3>{title} <span className={css.choiceCount}>{choices.length.toLocaleString()}</span></h3>
        <ul className={css.choiceList} aria-label={title}>
            {choices.map(({ id, label, detail }) => <li key={id}>
                <button type='button' aria-pressed={id === selected} onClick={() => onSelect(id)}>
                    <span>{label}</span>
                    {detail && <small>{detail}</small>}
                </button>
            </li>)}
        </ul>
    </section>;
}
