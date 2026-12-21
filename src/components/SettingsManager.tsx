import {Button, Group, NumberInput, Paper, Stack, Text} from "@mantine/core";
import {IconDeviceFloppy, IconRotateClockwise} from "@tabler/icons-react";
import {useState} from "react";
import {
    DEFAULT_MAX_FILE_SIZE_KB,
    MAX_MAX_FILE_SIZE_KB,
    MIN_MAX_FILE_SIZE_KB,
    formatFileSize,
    loadMaxFileSizeKb,
    parseMaxFileSizeKb,
    saveMaxFileSizeKb,
} from "../helpers/AppSettings.ts";

export const SettingsManager = () => {
    const [maxFileSizeKb, setMaxFileSizeKb] = useState<number | string>(() => loadMaxFileSizeKb());
    const [error, setError] = useState<string | null>(null);

    const handleSave = () => {
        const parsed = parseMaxFileSizeKb(maxFileSizeKb);
        if (parsed === null) {
            setError(`Enter a whole number between ${MIN_MAX_FILE_SIZE_KB} and ${MAX_MAX_FILE_SIZE_KB.toLocaleString()} KB.`);
            return;
        }
        if (saveMaxFileSizeKb(parsed)) {
            setMaxFileSizeKb(parsed);
            setError(null);
        }
    };

    const handleReset = () => {
        setMaxFileSizeKb(DEFAULT_MAX_FILE_SIZE_KB);
        saveMaxFileSizeKb(DEFAULT_MAX_FILE_SIZE_KB);
        setError(null);
    };

    return (
        <Paper withBorder p="md" style={{maxWidth: 560}}>
            <Stack gap="sm">
                <Text fw={600}>File size limit</Text>
                <Text c="dimmed" size="sm">
                    Files larger than this limit are skipped with an error instead of being included
                    in the composed content. Default is {DEFAULT_MAX_FILE_SIZE_KB} KB
                    ({formatFileSize(DEFAULT_MAX_FILE_SIZE_KB * 1000)}).
                </Text>

                <NumberInput
                    allowDecimal={false}
                    allowNegative={false}
                    label="Maximum file size"
                    max={MAX_MAX_FILE_SIZE_KB}
                    min={MIN_MAX_FILE_SIZE_KB}
                    step={50}
                    suffix=" KB"
                    value={maxFileSizeKb}
                    onChange={setMaxFileSizeKb}
                />

                {error && (
                    <Text c="red" size="sm">{error}</Text>
                )}

                <Group>
                    <Button leftSection={<IconDeviceFloppy size={18}/>} onClick={handleSave}>
                        Save
                    </Button>
                    <Button
                        leftSection={<IconRotateClockwise size={18}/>}
                        variant="subtle"
                        onClick={handleReset}
                    >
                        Reset to default
                    </Button>
                </Group>

                <Text c="dimmed" size="xs">
                    Changes apply immediately: files that were skipped for exceeding the previous
                    limit are retried automatically.
                </Text>
            </Stack>
        </Paper>
    );
};
