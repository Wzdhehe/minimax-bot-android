// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:dsh_app/bunny/plugin_compat/mcp_page.dart';
import 'package:dsh_app/bunny/plugin_compat/mobile_bridge.dart';

void main(){
  testWidgets('MCP settings validate address, pin owner and generation, confirm removal',(t)async{
    const channel=MethodChannel('minimax/bot-settings');
    final messenger=TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    final calls=<Map>[];
    final rows=<Map>[];
    messenger.setMockMethodCallHandler(channel,(call)async{
      expect(call.method,'bunnyMcp');
      final Map m=call.arguments;
      calls.add(m);
      switch(m['op']){
        case 'add':rows.add({'id':m['id'],'url':m['url'],'transport':m['transport'],'generation':'v1','enabled':true});
        case 'disable':rows.single['enabled']=false;
        case 'remove':rows.clear();
      }
      return {'owner':'local','services':rows};
    });
    addTearDown(()=>messenger.setMockMethodCallHandler(channel,null));
    await t.pumpWidget(MaterialApp(home:Scaffold(body:MobileMcpPage(admin:MobileAdmin((_,[m])async=>{'items':[]})))));
    await t.pumpAndSettle();
    Future<void> tap(String text)async{await t.tap(find.text(text).last);await t.pumpAndSettle();}
    await tap('添加服务');
    await t.enterText(find.byType(TextFormField).first,'demo');
    await t.enterText(find.byType(TextFormField).last,'http://example.org');
    await tap('保存并启用');
    expect(calls.length,1);
    await t.enterText(find.byType(TextFormField).last,'https://example.org/mcp');
    await tap('保存并启用');
    expect(calls.last['owner'],'local');
    await tap('demo');
    expect(calls.last,{'op':'disable','owner':'local','generation':'v1','id':'demo'});
    await tap('删除');
    await tap('取消');
    expect(rows.length,1);
    await tap('删除');
    await tap('删除');
    expect(rows,isEmpty);
  });
}
