import { act, fireEvent, render, screen } from '@testing-library/react';

import { CustomCell } from '#components/table';
import { TestProviders } from '#mocks';

import { DateSelect } from './DateSelect';

it.each(['Enter', 'Tab', 'blur'])(
  'commits only the latest date when %s follows input immediately',
  key => {
    const onUpdate = vi.fn();
    render(
      <CustomCell
        name="date"
        width={110}
        exposed
        value="2017-01-01"
        onUpdate={onUpdate}
        saveOnBlurAndKeyDown={false}
      >
        {({ onBlur, onKeyDown, onUpdate, onSave, shouldSaveFromKey }) => (
          <DateSelect
            value="2017-01-01"
            dateFormat="MM/dd/yyyy"
            inputProps={{ onBlur, onKeyDown }}
            shouldSaveFromKey={shouldSaveFromKey}
            onUpdate={onUpdate}
            onSelect={onSave}
          />
        )}
      </CustomCell>,
      { wrapper: TestProviders },
    );
    const input = screen.getByRole('textbox');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '01/02/2017' } });
    onUpdate.mockClear();
    act(() => {
      fireEvent.change(input, { target: { value: '01/03/2017' } });
      if (key === 'blur') {
        fireEvent.blur(input);
      } else {
        fireEvent.keyDown(input, { key });
      }
    });
    expect(onUpdate.mock.calls).toEqual([['2017-01-03']]);
  },
);
