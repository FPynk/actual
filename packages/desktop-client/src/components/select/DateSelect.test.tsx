import { act, fireEvent, render, screen } from '@testing-library/react';

import { TestProviders } from '#mocks';

import { DateSelect } from './DateSelect';

describe('DateSelect', () => {
  it.each(['Enter', 'blur'] as const)(
    'commits the arrow-selected date on %s in the non-embedded picker',
    commit => {
      const onSelect = vi.fn();
      const onUpdate = vi.fn();
      render(
        <DateSelect
          value="2017-01-01"
          dateFormat="MM/dd/yyyy"
          onSelect={onSelect}
          onUpdate={onUpdate}
        />,
        { wrapper: TestProviders },
      );

      const input = screen.getByRole('textbox');
      fireEvent.focus(input);
      onUpdate.mockClear();
      fireEvent.keyDown(input, { key: 'ArrowRight' });
      expect(onUpdate).toHaveBeenCalledTimes(1);
      expect(onUpdate).toHaveBeenLastCalledWith('2017-01-02');
      if (commit === 'Enter') {
        fireEvent.keyDown(input, { key: 'Enter' });
      } else {
        fireEvent.blur(input);
      }

      expect(onSelect).toHaveBeenLastCalledWith('2017-01-02');
      expect(input).toHaveValue('01/02/2017');
    },
  );

  it('commits a valid date when input and blur occur before effects run', () => {
    const onSelect = vi.fn();
    render(
      <DateSelect
        value="2017-01-01"
        dateFormat="MM/dd/yyyy"
        onSelect={onSelect}
      />,
      { wrapper: TestProviders },
    );

    const input = screen.getByRole('textbox');
    act(() => {
      fireEvent.change(input, { target: { value: '01/01/2020' } });
      fireEvent.blur(input);
    });

    expect(onSelect).toHaveBeenLastCalledWith('2020-01-01');
  });

  it('commits a short-year date when Enter immediately follows input', () => {
    const onSelect = vi.fn();
    render(
      <DateSelect
        value="2017-01-01"
        dateFormat="MM/dd/yyyy"
        onSelect={onSelect}
      />,
      { wrapper: TestProviders },
    );

    const input = screen.getByRole('textbox');
    act(() => {
      fireEvent.change(input, { target: { value: '1/2/20' } });
      fireEvent.keyDown(input, { key: 'Enter' });
    });

    expect(onSelect).toHaveBeenLastCalledWith('2020-01-02');
    expect(input).toHaveValue('01/02/2020');
  });

  it('uses the configured date format when committing an immediate blur', () => {
    const onSelect = vi.fn();
    render(
      <DateSelect
        value="2017-01-01"
        dateFormat="dd/MM/yyyy"
        onSelect={onSelect}
      />,
      { wrapper: TestProviders },
    );

    const input = screen.getByRole('textbox');
    act(() => {
      fireEvent.change(input, { target: { value: '31/01/2020' } });
      fireEvent.blur(input);
    });

    expect(onSelect).toHaveBeenLastCalledWith('2020-01-31');
  });

  it.each(['', 'not a date'])(
    'restores the last valid date when blurred with %j',
    inputValue => {
      const onSelect = vi.fn();
      render(
        <DateSelect
          value="2017-01-01"
          dateFormat="MM/dd/yyyy"
          onSelect={onSelect}
        />,
        { wrapper: TestProviders },
      );

      const input = screen.getByRole('textbox');
      fireEvent.change(input, { target: { value: inputValue } });
      fireEvent.blur(input);

      expect(onSelect).toHaveBeenLastCalledWith('2017-01-01');
      expect(input).toHaveValue('01/01/2017');
    },
  );

  it.each(['01/02/2', '01/02/202'])(
    'does not commit the incomplete year in %s',
    inputValue => {
      const onSelect = vi.fn();
      render(
        <DateSelect
          value="2017-01-01"
          dateFormat="MM/dd/yyyy"
          onSelect={onSelect}
        />,
        { wrapper: TestProviders },
      );
      const input = screen.getByRole('textbox');
      fireEvent.change(input, { target: { value: inputValue } });
      fireEvent.blur(input);
      expect(onSelect).toHaveBeenLastCalledWith('2017-01-01');
    },
  );

  it('restores the original date when Escape is followed immediately by blur', () => {
    const onSelect = vi.fn();
    render(
      <DateSelect
        value="2017-01-01"
        dateFormat="MM/dd/yyyy"
        onSelect={onSelect}
      />,
      { wrapper: TestProviders },
    );
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: '01/02/2020' } });
    act(() => {
      fireEvent.keyDown(input, { key: 'Escape' });
      fireEvent.blur(input);
    });
    expect(onSelect).toHaveBeenLastCalledWith('2017-01-01');
  });

  it('does not submit a canceled date when the original value was empty', () => {
    const onSelect = vi.fn();
    render(
      <DateSelect value="" dateFormat="MM/dd/yyyy" onSelect={onSelect} />,
      {
        wrapper: TestProviders,
      },
    );
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: '01/02/2020' } });
    act(() => {
      fireEvent.keyDown(input, { key: 'Escape' });
      fireEvent.blur(input);
    });
    expect(onSelect).not.toHaveBeenCalled();
    expect(input).toHaveValue('');
  });

  it('discards a pending picker selection when the external date changes', () => {
    const onSelect = vi.fn();
    const { rerender } = render(
      <DateSelect
        value="2017-01-01"
        dateFormat="MM/dd/yyyy"
        onSelect={onSelect}
      />,
      { wrapper: TestProviders },
    );
    const input = screen.getByRole('textbox');
    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: 'ArrowRight' });
    rerender(
      <DateSelect
        value="2020-01-03"
        dateFormat="MM/dd/yyyy"
        onSelect={onSelect}
      />,
    );
    fireEvent.blur(input);
    expect(onSelect).toHaveBeenLastCalledWith('2020-01-03');
  });
});
