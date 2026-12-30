"""Exercise the shipped Python entry point with simulated Apple frameworks only."""
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
import runpy
import sys
from unittest.mock import MagicMock, patch

bridge = Path(__file__).resolve().parents[1] / 'scripts' / 'provider-keychain.py'


def check(mode, *, disable_error=False):
    fake, core, security = MagicMock(), MagicMock(), MagicMock()
    fake.CDLL.side_effect = [core, security]
    fake.c_void_p.in_dll.side_effect = lambda library, key: key
    events = []
    core.CFDictionarySetValue.side_effect = lambda query, key, value: events.append((key, value))

    def disable(flag):
        events.append(('interaction', flag))
        return int(disable_error)

    def read(query, result):
        events.append(('copy', result is not None))
        return -25308

    security.SecKeychainSetUserInteractionAllowed.side_effect = disable
    security.SecItemCopyMatching.side_effect = read
    args = [str(bridge), mode, 'test-ocr', 'https://example.invalid']
    with patch.dict(sys.modules, {'ctypes': fake}), patch.object(sys, 'argv', args), patch.object(sys, 'platform', 'darwin'):
        try:
            runpy.run_path(str(bridge), run_name='__main__')
        except SystemExit as exc:
            assert exc.code == (2 if mode == 'exists' and not disable_error else 4), exc
        else:
            raise AssertionError('unexpected access')
    flags = [('interaction', 0), ('kSecUseAuthenticationUI', 'kSecUseAuthenticationUIFail')]
    if disable_error:
        assert events[-1] == flags[0] and not security.SecItemCopyMatching.called
        return
    if mode == 'authorize':
        assert all(flag not in events for flag in flags)
    else:
        assert all(flag in events[:-1] for flag in flags)
    assert events[-1] == ('copy', mode != 'exists')
    assert (('kSecReturnData', 'kCFBooleanTrue') in events) == (mode != 'exists')


for operation in ('exists', 'read'):
    check(operation)
    check(operation, disable_error=True)
check('authorize')


def check_interactive_write():
    fake, core, security = MagicMock(), MagicMock(), MagicMock()
    fake.CDLL.side_effect = [core, security]
    fake.c_void_p.in_dll.side_effect = lambda library, key: key
    security.SecItemUpdate.return_value = 0
    output = StringIO()
    args = [str(bridge), 'write', 'minimax', 'https://api.minimax.cn/v1']
    with patch.dict(sys.modules, {'ctypes': fake}), patch.object(sys, 'argv', args), patch.object(sys, 'platform', 'darwin'):
        with patch.object(sys.stdin, 'isatty', return_value=True), patch('getpass.getpass', return_value='test-value') as hidden:
            with redirect_stdout(output):
                runpy.run_path(str(bridge), run_name='__main__')
            hidden.assert_called_once()
    assert 'test-value' not in output.getvalue()
    assert any(call.args[1] == b'local.echopaper.minimax' for call in core.CFStringCreateWithCString.call_args_list)
    security.SecItemUpdate.assert_called_once()
    security.SecItemCopyMatching.assert_not_called()


check_interactive_write()
