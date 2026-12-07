"""Durable alert delivery regressions; no external services are contacted."""
import http.client as http_client
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

HOME = tempfile.TemporaryDirectory(prefix="corium-automation-test-")
os.environ["STRATA_HOME"] = HOME.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import core
import automation
import alerts
import hooks

core.init_db()


class Sender:
    def __init__(self):
        self.sent = 0
        self.kinds = []
    def configured(self):
        return True
    def hooks(self):
        return ["https://hooks.example/secret-token"]
    def send(self, *args, **kwargs):
        self.sent += 1
        self.kinds.append(kwargs.get('kind'))


class AutomationTest(unittest.TestCase):
    def setUp(self):
        self.db = core.connect()
        self.db.execute("DELETE FROM alert_delivery")
        self.db.execute("DELETE FROM automation_destination")
        self.db.execute("DELETE FROM alert")
        self.db.execute("DELETE FROM meta WHERE k='alert_delivery_since'")
        self.db.execute("INSERT INTO alert(ts,kind,severity,title,detail,key) VALUES(?,?,?,?,?,?)",
                        (time.time(), 'health', 'critical', 'Service down', '', 'test'))
        self.db.commit()
        self.sender = Sender()
    def tearDown(self):
        self.db.close()

    def test_health_check_failure_does_not_block_other_tasks(self):
        worker = alerts.Alerts(None, None, None)
        with mock.patch.object(worker, 'checks', side_effect=RuntimeError('probe failed')), \
             mock.patch.object(worker, 'deliver') as deliver, mock.patch.object(worker, 'digest') as digest, \
             mock.patch.object(alerts, 'log'):
            worker.tick()
        deliver.assert_called_once()
        digest.assert_called_once()

    def test_failed_hook_retries_without_repeating_successful_email(self):
        with mock.patch.object(hooks, 'url_of', return_value='https://hooks.example/secret-token'), \
             mock.patch.object(hooks, 'deliver_alerts', side_effect=RuntimeError('secret-token')):
            automation.deliver(self.sender)
        rows = automation.history()['deliveries']
        self.assertEqual({r['state'] for r in rows}, {'delivered', 'queued'})
        self.assertNotIn('secret-token', str(rows))
        self.assertEqual(self.sender.sent, 1)
        self.db.execute("UPDATE alert_delivery SET not_before=0 WHERE state='queued'")
        self.db.commit()
        with mock.patch.object(hooks, 'url_of', return_value='https://hooks.example/secret-token'), \
             mock.patch.object(hooks, 'deliver_alerts', side_effect=lambda url, rows, level: {r['id'] for r in rows}):
            automation.deliver(self.sender)
        self.assertEqual({r['state'] for r in automation.history()['deliveries']}, {'delivered'})
        self.assertEqual(self.sender.sent, 1)

    def test_lease_recovery_and_stale_worker_cannot_complete_claim(self):
        automation.enqueue(self.sender, now=time.time())
        first = automation.claim(now=10000000000)
        second = automation.claim(now=10000000000 + automation.LEASE_SECONDS + 1)
        self.assertIsNotNone(first)
        self.assertIsNotNone(second)
        automation.settle(first, {r['id'] for r in first['rows']}, now=10000001000)
        states = self.db.execute("SELECT state FROM alert_delivery WHERE lease=?", (second['lease'],)).fetchall()
        self.assertTrue(states)
        self.assertEqual(states[0][0], 'running')
        self.assertEqual(self.db.execute('SELECT sent FROM alert').fetchone()[0], 0)

    def test_lower_attempt_limit_stops_already_queued_retry(self):
        now = time.time()
        automation.enqueue(self.sender, now)
        batch = automation.claim(now)
        self.assertEqual(batch['destination'], 'email')
        automation.settle(batch, error=RuntimeError('failure'), now=now)
        automation.configure('email', False, 1)
        automation.claim(now + 60)
        row = self.db.execute("SELECT state,attempts FROM alert_delivery WHERE destination='email'").fetchone()
        self.assertEqual(row, ('failed', 1))

    def test_pause_resume_and_custom_attempt_limit(self):
        automation.enqueue(self.sender)
        dest = 'hook:' + hooks.hook_id(self.sender.hooks()[0])
        automation.configure(dest, True, 1)
        automation.deliver(self.sender)
        rows = {r['destination']: r for r in automation.history()['deliveries']}
        self.assertEqual(rows['email']['state'], 'delivered')
        self.assertEqual(rows[dest]['state'], 'queued')
        automation.configure(dest, False, 1)
        with mock.patch.object(hooks, 'url_of', return_value='https://hooks.example/secret-token'), \
             mock.patch.object(hooks, 'deliver_alerts', side_effect=RuntimeError('failed')):
            automation.deliver(self.sender)
        rows = {r['destination']: r for r in automation.history()['deliveries']}
        self.assertEqual(rows[dest]['state'], 'failed')
        self.assertEqual(rows[dest]['attempts'], 1)
        self.assertEqual(self.sender.sent, 1)
        with self.assertRaises(ValueError):
            automation.configure(dest, False, 0)

    def test_notify_reaches_hooks_only_through_their_own_rendering(self):
        # a plain subject/text post would skip hooks.render's per-service escaping (Slack <!channel>, links)
        worker = alerts.Alerts(None, None, None)
        with mock.patch.dict(core.CFG['alerts'], {'webhooks': ['https://hooks.slack.com/services/x']}), \
             mock.patch.object(worker, 'configured', return_value=True), mock.patch.object(worker, 'send'), \
             mock.patch.object(hooks, 'post') as post, mock.patch.object(hooks, 'deliver_test') as test:
            worker.notify('<!channel> s', 't', 'h')
            post.assert_not_called()
            worker.notify('s', 't', 'h', 'info', ('test', {'requested_by': 'owner'}))
            test.assert_called_once_with('https://hooks.slack.com/services/x', 'owner')

    def test_visitor_line_break_in_alert_title_cannot_break_ntfy_delivery(self):
        # a gate user name like "x\ny" ends up in an alert title, then in ntfy's Title header
        worker = alerts.Alerts(None, None, None)
        aid = worker.raise_('gate', 'warning', 'Gate login for x\r\ny\x1bz on drive locked')
        title = self.db.execute('SELECT title FROM alert WHERE id=?', (aid,)).fetchone()[0]
        self.assertEqual(title, 'Gate login for x y z on drive locked')
        sent = []
        def http(url, method, data, headers, kind):
            c = http_client.HTTPConnection('ntfy.example')  # putheader validates without connecting
            c.putrequest(method, '/topic')
            for k, v in headers.items():
                c.putheader(k, v)
            sent.append(headers)
            return b''
        with mock.patch.object(hooks, '_http', side_effect=http):  # a title from any other source, too
            hooks.post('https://ntfy.example/topic', 'ntfy', {'title': 'a\nb\rc', 'message': 'm', 'tags': 'x\n',
                                                               'click': 'https://example.com/\r\nX: y'})
        self.assertEqual(sent[0]['Title'], 'a b c')
        self.assertFalse(any(ch in v for v in sent[0].values() for ch in '\r\n'))

    def test_status_batches_do_not_skip_alerts_beyond_eight(self):
        for i in range(11):
            self.db.execute("INSERT INTO alert(ts,kind,severity,title,detail,key) VALUES(?,?,?,?,?,?)",
                            (time.time(), 'health', 'critical', 'Service down', '', str(i)))
        self.db.commit()
        self.sender.configured = lambda: False
        batches = []
        def send_hook(url, rows, level):
            batches.append(len(rows))
            return {r['id'] for r in rows}
        with mock.patch.object(hooks, 'url_of', return_value='https://hooks.example/secret-token'), \
             mock.patch.object(hooks, 'deliver_alerts', side_effect=send_hook):
            automation.deliver(self.sender)
        self.assertEqual(batches, [8, 4])
        self.assertEqual(automation.history()['counts'].get('delivered'), 12)

    def test_retry_only_failed_records(self):
        automation.enqueue(self.sender)
        did = self.db.execute('SELECT id FROM alert_delivery LIMIT 1').fetchone()[0]
        with self.assertRaises(ValueError):
            automation.retry(did)
        self.db.execute("UPDATE alert_delivery SET state='failed', attempts=6 WHERE id=?", (did,))
        self.db.commit()
        automation.retry(did)
        self.assertEqual(self.db.execute('SELECT state,attempts FROM alert_delivery WHERE id=?', (did,)).fetchone(), ('queued', 0))

    def test_per_alert_hour_limit_uses_successful_deliveries(self):
        for _ in range(2):
            self.db.execute("INSERT INTO alert(ts,kind,severity,title,detail,key) VALUES(?,?,?,?,?,?)",
                            (time.time(), 'health', 'critical', 'Service down', '', 'test'))
        self.db.commit()
        self.sender.hooks = lambda: []
        with mock.patch.dict(core.CFG['alerts'], {'max_per_alert_per_hour': 1}):
            automation.deliver(self.sender)
        self.assertEqual(self.sender.sent, 1)
        self.assertEqual(self.sender.kinds, ['alert'])
        self.assertEqual(dict(self.db.execute("SELECT state,count(*) FROM alert_delivery GROUP BY state")),
                         {'delivered': 1, 'skipped': 2})
        self.db.execute("UPDATE alert_delivery SET updated=? WHERE state='delivered'", (time.time() - 3601,))
        self.db.execute("INSERT INTO alert(ts,kind,severity,title,detail,key) VALUES(?,?,?,?,?,?)",
                        (time.time(), 'health', 'critical', 'Service down', '', 'test'))
        self.db.commit()
        with mock.patch.dict(core.CFG['alerts'], {'max_per_alert_per_hour': 1}):
            automation.deliver(self.sender)
        self.assertEqual(self.sender.sent, 2)

    def test_silenced_alert_mail_is_optional(self):
        self.sender.hooks = lambda: []
        with mock.patch.dict(core.CFG['alerts'], {'silenced_alerts': ['test'], 'mail_silenced': False}):
            automation.deliver(self.sender)
        self.assertEqual(self.sender.sent, 0)
        self.assertEqual(self.db.execute("SELECT state FROM alert_delivery").fetchone()[0], 'skipped')
        self.db.execute("INSERT INTO alert(ts,kind,severity,title,detail,key) VALUES(?,?,?,?,?,?)",
                        (time.time(), 'health', 'critical', 'Service down', '', 'test'))
        self.db.commit()
        with mock.patch.dict(core.CFG['alerts'], {'silenced_alerts': ['test'], 'mail_silenced': True}):
            automation.deliver(self.sender)
        self.assertEqual(self.sender.sent, 1)

    def test_alert_alias_does_not_change_account_mail_sender(self):
        worker = alerts.Alerts(None, None, None)
        cfg = {'from': 'Owner <owner@example.com>', 'alert_from': '', 'smtp': {'host': 'mail.example.com'},
               'provider': 'smtp', 'max_per_hour': 12}
        with mock.patch.dict(core.CFG, {'alerts': cfg}), mock.patch.object(alerts, 'send_smtp') as smtp:
            worker.send_to(['user@example.com'], 'subject', 'text', 'html', kind='alert')
            worker.send_to(['user@example.com'], 'subject', 'text', 'html', kind='code')
            cfg['alert_from'] = 'alerts@custom.example'
            worker.send_to(['user@example.com'], 'subject', 'text', 'html', kind='alert')
        self.assertEqual([c.args[1] for c in smtp.call_args_list],
                         ['corium@example.com', 'Owner <owner@example.com>', 'alerts@custom.example'])


if __name__ == '__main__':
    unittest.main()
